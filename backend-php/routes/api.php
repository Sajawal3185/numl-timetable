<?php

/*
| Every endpoint of the API. Laravel adds the /api prefix to everything here.
|
| One group per Python router, in alphabetical order (like backend/app/main.py),
| so two PRs adding routes don't touch the same lines. See CONVENTIONS.md.
|
|   Route::get('/rooms', [RoomController::class, 'index'])->middleware('jwt');            // any logged-in user
|   Route::post('/rooms', [RoomController::class, 'store'])->middleware('role:hod,admin'); // these roles only
*/
use App\Http\Controllers\Api\TeacherExemptionRequestController;
use App\Http\Controllers\Api\AdminUserController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\DepartmentDataController;
use App\Http\Controllers\Api\EventController;
use App\Http\Controllers\Api\HealthController;
use App\Http\Controllers\Api\MakeupController;
use App\Http\Controllers\Api\NotificationController;
use App\Http\Controllers\Api\RoomController;
use App\Http\Controllers\Api\SignupController;
use App\Http\Controllers\Api\SwapController;
use App\Http\Controllers\Api\TeacherProfileController;
use App\Http\Controllers\Api\TimetableController;
use App\Http\Controllers\Api\TimetableDraftController;
use App\Http\Controllers\Api\TimetableEntryController;
use App\Services\DepartmentImport;
use App\Support\Roles;
use Illuminate\Support\Facades\Route;

// --- admin: the users screen (new in PHP, not in FastAPI) ---------------------
// Admins; coordinators for their own department's staff (names, teacher records);
// the HOD for their own department's coordinator (teacher <-> coordinator). RoleChange.
Route::prefix('admin')->controller(AdminUserController::class)->middleware('role:'.Roles::list([Roles::ADMIN, Roles::COORDINATOR, Roles::HOD]))->group(function () {
    Route::get('/users', 'index');
    Route::put('/users/{userId}', 'update')->whereNumber('userId');
});

// --- auth (routers/auth.py) ---------------------------------------------------
Route::prefix('auth')->controller(AuthController::class)->group(function () {
    // throttle:auth (AppServiceProvider), over any limit = 429 + Retry-After:
    //   10 a minute per account per address
    //   30 a minute per account, from any address
    //  100 a minute per address, any accounts
    // login and activate share ONE budget: 6 logins + 4 activations for the
    // same account count as 10.
    Route::post('/login', 'login')->middleware('throttle:auth');
    Route::post('/activate', 'activate')->middleware('throttle:auth');
    Route::get('/me', 'me')->middleware('jwt');
    Route::post('/users', 'createUser')->middleware('role:admin');
    // A student picks another section (their timetable is their section's week).
    Route::put('/me/section', 'setSection')->middleware('role:'.Roles::STUDENT);
});

// --- department lists from a file (new in PHP) --------------------------------
// The department's coordinator, or an admin (checked in the controller). Not the HOD (Roles::ADMINS).
Route::post('/departments/{departmentId}/import/{kind}', [DepartmentDataController::class, 'import'])
    ->whereNumber('departmentId')->whereIn('kind', DepartmentImport::KINDS)
    ->middleware(['role:'.Roles::list(Roles::ADMINS), 'throttle:imports']);

// --- events (routers/events.py) -----------------------------------------------
Route::prefix('events')->controller(EventController::class)->group(function () {
    Route::get('/', 'index')->middleware('jwt');
    Route::get('/{eventId}', 'show')->whereNumber('eventId')->middleware('jwt');
    Route::post('/', 'store')->middleware('role:'.Roles::list(Roles::ADMINS));
    Route::put('/{eventId}', 'update')->whereNumber('eventId')->middleware('role:'.Roles::list(Roles::ADMINS));
    Route::delete('/{eventId}', 'destroy')->whereNumber('eventId')->middleware('role:'.Roles::list(Roles::ADMINS));
});

// --- signup and forgot password (#93's routers/signup.py), all public ------------
// Per-email limits live in EmailCodes: one code a minute, 5 wrong tries an hour.
// throttle:email-codes adds a per-address limit (AppServiceProvider).
Route::prefix('auth')->controller(SignupController::class)->group(function () {
    Route::get('/signup-options', 'options');
    Route::middleware('throttle:email-codes')->group(function () {
        Route::post('/signup', 'signup');
        Route::post('/verify-email', 'verify');
        Route::post('/resend-code', 'resend');
        Route::post('/forgot-password', 'forgot');
        Route::post('/reset-password', 'reset');
    });
});

// --- health -------------------------------------------------------------------
Route::get('/health', HealthController::class);

// --- makeup classes (routers/makeup.py) --------------------------------------
Route::prefix('makeup')->controller(MakeupController::class)->group(function () {
    Route::post('/find-slots', 'findSlots')->middleware('role:'.Roles::list(Roles::STAFF));
    Route::post('/', 'store')->middleware('role:'.Roles::list(Roles::STAFF));
    Route::get('/', 'index')->middleware('jwt');
    // R37, R38, R53; Q6, Q11 (web_hod.docx, 18 Dec): own makeups are requests the
    // coordinator decides (the HOD the coordinator's own; MakeupController::canDecide)
    Route::get('/requests', 'requests')->middleware('role:'.Roles::list(Roles::STAFF));
    Route::post('/{makeupId}/approve', 'approve')->whereNumber('makeupId')->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));
    Route::post('/{makeupId}/reject', 'reject')->whereNumber('makeupId')->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));
    Route::post('/{makeupId}/cancel', 'cancel')->whereNumber('makeupId')->middleware('role:'.Roles::list(Roles::TEACHING));
});

// --- notifications (routers/notifications.py) --------------------------------
Route::prefix('notifications')->controller(NotificationController::class)->middleware('jwt')->group(function () {
    Route::get('/', 'index');
    Route::get('/unread-count', 'unreadCount');
    Route::patch('/{notificationId}/read', 'markRead')->whereNumber('notificationId');
    Route::post('/read-all', 'markAllRead');
});

// --- rooms and reference data (routers/rooms.py) -----------------------------
Route::controller(RoomController::class)->group(function () {
    Route::get('/rooms', 'index')->middleware('jwt');
    Route::get('/rooms/empty', 'empty')->middleware('jwt');   // before /rooms/{roomId}
    Route::get('/rooms/{roomId}', 'show')->whereNumber('roomId')->middleware('jwt');
    Route::post('/rooms', 'store')->middleware('role:'.Roles::ADMIN);   // a new room: admins only (a coordinator uploads a rooms list)
    Route::put('/rooms/{roomId}', 'update')->whereNumber('roomId')->middleware('role:'.Roles::list(Roles::ADMINS));
    Route::get('/departments', 'departments')->middleware('jwt');
    Route::get('/courses', 'courses')->middleware('jwt');
    Route::get('/sections', 'sections')->middleware('jwt');   // new in PHP
    Route::put('/sections/{sectionId}', 'updateSection')->whereNumber('sectionId')->middleware('role:'.Roles::list(Roles::ADMINS));   // new in PHP
    Route::get('/teachers', 'teachers')->middleware('jwt');   // new in PHP
});

// --- swaps (routers/swaps.py) ------------------------------------------------
// web_hod.docx R33-R36 and Q4/Q6 (18 Dec): anyone who teaches requests, cancels,
// and accepts or declines a swap of their class; the coordinator decides, the
// HOD only a swap the coordinator is part of (SwapService::canDecide).
Route::prefix('swap-requests')->controller(SwapController::class)->group(function () {
    Route::post('/', 'store')->middleware('role:'.Roles::list(Roles::TEACHING));
    Route::get('/', 'index')->middleware('role:'.Roles::list(Roles::STAFF));
    Route::post('/{swapId}/accept', 'accept')->whereNumber('swapId')->middleware('role:'.Roles::list(Roles::TEACHING));
    Route::post('/{swapId}/decline', 'decline')->whereNumber('swapId')->middleware('role:'.Roles::list(Roles::TEACHING));
    Route::post('/{swapId}/approve', 'approve')->whereNumber('swapId')->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));
    Route::post('/{swapId}/reject', 'reject')->whereNumber('swapId')->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));
    Route::post('/{swapId}/cancel', 'cancel')->whereNumber('swapId')->middleware('role:'.Roles::list(Roles::TEACHING));
});

// --- teacher profile ----------------------------------------------------------
// A teacher can only view and update their own profile and password.
Route::prefix('teacher/profile')
    ->controller(TeacherProfileController::class)
    ->middleware(['jwt', 'role:'.Roles::TEACHER])
    ->group(function () {
        Route::get('/', 'show');
        Route::put('/', 'update');
        Route::post('/password', 'changePassword');
    });

// --- timetable (routers/timetable.py) ----------------------------------------
Route::get('/timetable', [TimetableController::class, 'index'])->middleware('jwt');
Route::post('/timetable/import', [TimetableController::class, 'import'])->middleware(['role:'.Roles::list(Roles::ADMINS), 'throttle:imports']);
// One class by hand, live (new in PHP): an admin. A coordinator gets 403 naming the draft (R8, Q2;
// checked in the controller, so the message is that one). Not the HOD.
Route::controller(TimetableEntryController::class)->middleware('role:'.Roles::list(Roles::ADMINS))->group(function () {
    Route::post('/timetable', 'store');
    Route::put('/timetable/{entryId}', 'update')->whereNumber('entryId');
    Route::delete('/timetable/{entryId}', 'destroy')->whereNumber('entryId');
});
// Timetable drafts (web_hod.docx R5, R8-R22; Q2, Q3, Q5): the coordinator changes and sends,
// the department's HOD (or an admin) approves or rejects. Teachers and students: none (R22).
Route::prefix('timetable-drafts')->controller(TimetableDraftController::class)->group(function () {
    $readers = 'role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]);
    $editors = 'role:'.Roles::list([Roles::COORDINATOR, Roles::ADMIN]);   // R5: not the HOD
    $deciders = 'role:'.Roles::list([Roles::HOD, Roles::ADMIN]);          // R19: not the coordinator
    Route::get('/', 'index')->middleware($readers);
    Route::get('/{draftId}', 'show')->whereNumber('draftId')->middleware($readers);
    Route::post('/', 'store')->middleware($editors);
    Route::post('/{draftId}/entries', 'addEntry')->whereNumber('draftId')->middleware($editors);
    Route::put('/{draftId}/entries/{entryId}', 'updateEntry')->whereNumber(['draftId', 'entryId'])->middleware($editors);
    Route::delete('/{draftId}/entries/{entryId}', 'removeEntry')->whereNumber(['draftId', 'entryId'])->middleware($editors);
    Route::post('/{draftId}/submit', 'submit')->whereNumber('draftId')->middleware($editors);
    Route::post('/{draftId}/discard', 'discard')->whereNumber('draftId')->middleware($editors);
    Route::post('/{draftId}/approve', 'approve')->whereNumber('draftId')->middleware($deciders);
    Route::post('/{draftId}/reject', 'reject')->whereNumber('draftId')->middleware($deciders);
});

// --- teacher exemption requests ----------------------------------------------
Route::prefix('teacher-exemption-requests')
    ->controller(TeacherExemptionRequestController::class)
    ->group(function () {
        // A teacher, or the coordinator (who teaches too), asks for one class on one date.
        Route::post('/', 'store')
            ->middleware('role:'.Roles::list([Roles::TEACHER, Roles::COORDINATOR]));

        // ?scope=mine: their own; to_decide: the ones they decide.
        Route::get('/', 'index')
            ->middleware('role:'.Roles::list(Roles::STAFF));

        // The coordinator decides a teacher's, the HOD only the coordinator's own,
        // an admin any (TeacherExemptionService::canDecide).
        Route::post('/{requestId}/approve', 'approve')
            ->whereNumber('requestId')
            ->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));

        Route::post('/{requestId}/reject', 'reject')
            ->whereNumber('requestId')
            ->middleware('role:'.Roles::list([Roles::COORDINATOR, Roles::HOD, Roles::ADMIN]));
    });
