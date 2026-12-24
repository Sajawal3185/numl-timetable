<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\User;
use App\Services\DepartmentImport;
use App\Support\Roles;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * Every write route, every role (web_hod.docx R1-R5, R19, R23, R34, R39; answers
 * of 18 Dec Q5-Q8, Q11): which roles get past the route's role check. A role
 * that is refused there gets 403 with Roles::DENIED whatever it sends; the rest
 * reach the controller, which checks the department, the owner and the data
 * (the other tests). A write route added without a line here fails the test,
 * so nobody opens a route to the HOD by accident.
 */
class RoleGridTest extends TestCase
{
    private const ALL = 'student teacher hod coordinator admin';

    private const TEACHING = 'teacher hod coordinator';

    private const STAFF = 'teacher hod coordinator admin';

    private const DECIDERS = 'hod coordinator admin';

    private const DEPARTMENT_DATA = 'coordinator admin';   // Q7: not the HOD

    /** "METHOD uri" => the roles that get past the role check. */
    private const GRID = [
        // the users screen: the HOD for the coordinator (R23-R25), the coordinator for names (Q8); RoleChange decides
        'PUT api/admin/users/{userId}' => self::DECIDERS,
        'POST api/auth/users' => 'admin',
        // #44: a teacher's own profile; #30: exemptions (a teacher or the coordinator asks; the coordinator decides, the HOD the coordinator's own)
        'PUT api/teacher/profile' => 'teacher',
        'POST api/teacher/profile/password' => 'teacher',
        'POST api/teacher-exemption-requests' => 'teacher coordinator',
        'POST api/teacher-exemption-requests/{requestId}/approve' => self::DECIDERS,
        'POST api/teacher-exemption-requests/{requestId}/reject' => self::DECIDERS,
        'PUT api/auth/me/section' => 'student',
        'POST api/auth/login' => self::ALL,
        'POST api/auth/activate' => self::ALL,
        'POST api/auth/signup' => self::ALL,
        'POST api/auth/verify-email' => self::ALL,
        'POST api/auth/resend-code' => self::ALL,
        'POST api/auth/forgot-password' => self::ALL,
        'POST api/auth/reset-password' => self::ALL,
        // R1-R4, R39, Q7: the department's data is the coordinator's and the admin's
        'POST api/departments/{departmentId}/import/{kind}' => self::DEPARTMENT_DATA,
        'POST api/events' => self::DEPARTMENT_DATA,
        'PUT api/events/{eventId}' => self::DEPARTMENT_DATA,
        'DELETE api/events/{eventId}' => self::DEPARTMENT_DATA,
        'POST api/rooms' => 'admin',   // #12: a new room is an admin's
        'PUT api/rooms/{roomId}' => self::DEPARTMENT_DATA,
        'PUT api/sections/{sectionId}' => self::DEPARTMENT_DATA,
        'POST api/timetable/import' => self::DEPARTMENT_DATA,
        // live: an admin's (Q5); a coordinator gets past the role check and is sent to the draft (asserted below)
        'POST api/timetable' => self::DEPARTMENT_DATA,
        'PUT api/timetable/{entryId}' => self::DEPARTMENT_DATA,
        'DELETE api/timetable/{entryId}' => self::DEPARTMENT_DATA,
        // drafts: the coordinator changes and sends (R8, R9); the HOD or an admin decides (R12-R19, Q5)
        'POST api/timetable-drafts' => self::DEPARTMENT_DATA,
        'POST api/timetable-drafts/{draftId}/entries' => self::DEPARTMENT_DATA,
        'PUT api/timetable-drafts/{draftId}/entries/{entryId}' => self::DEPARTMENT_DATA,
        'DELETE api/timetable-drafts/{draftId}/entries/{entryId}' => self::DEPARTMENT_DATA,
        'POST api/timetable-drafts/{draftId}/submit' => self::DEPARTMENT_DATA,
        'POST api/timetable-drafts/{draftId}/discard' => self::DEPARTMENT_DATA,
        'POST api/timetable-drafts/{draftId}/approve' => 'hod admin',
        'POST api/timetable-drafts/{draftId}/reject' => 'hod admin',
        // makeups: everyone who teaches asks; the coordinator decides, the HOD the coordinator's own (Q6, Q11)
        'POST api/makeup/find-slots' => self::STAFF,
        'POST api/makeup' => self::STAFF,
        'POST api/makeup/{makeupId}/approve' => self::DECIDERS,
        'POST api/makeup/{makeupId}/reject' => self::DECIDERS,
        'POST api/makeup/{makeupId}/cancel' => self::TEACHING,
        // swaps: R33-R36, R40, Q6
        'POST api/swap-requests' => self::TEACHING,
        'POST api/swap-requests/{swapId}/accept' => self::TEACHING,
        'POST api/swap-requests/{swapId}/decline' => self::TEACHING,
        'POST api/swap-requests/{swapId}/cancel' => self::TEACHING,
        'POST api/swap-requests/{swapId}/approve' => self::DECIDERS,
        'POST api/swap-requests/{swapId}/reject' => self::DECIDERS,
        'PATCH api/notifications/{notificationId}/read' => self::ALL,
        'POST api/notifications/read-all' => self::ALL,
    ];

    public function test_each_write_route_lets_exactly_these_roles_past_the_role_check(): void
    {
        $dept = Department::factory()->create(['code' => 'SE']);
        $users = [];
        foreach (explode(' ', self::ALL) as $role) {
            $users[$role] = User::factory()->role($role)->create(['department_id' => $dept->id]);
        }

        $seen = [];
        foreach (Route::getRoutes() as $route) {
            if (! str_starts_with($route->uri(), 'api/')) {
                continue;
            }
            foreach (array_diff($route->methods(), ['GET', 'HEAD']) as $method) {
                $key = "$method {$route->uri()}";
                $seen[] = $key;
                $this->assertArrayHasKey($key, self::GRID, "$key is a write route with no line in RoleGridTest::GRID");
                $uri = '/'.str_replace('{kind}', DepartmentImport::KINDS[0], preg_replace('/\{(?!kind)[^}]+\}/', '999999', $route->uri()));
                $past = [];
                foreach ($users as $role => $user) {
                    $this->app['auth']->forgetGuards();
                    $r = $this->withToken($this->tokenFor($user))->json($method, $uri, []);
                    if (! ($r->status() === 403 && $r->json('detail') === Roles::DENIED)) {
                        $past[] = $role;
                    }
                }
                $this->assertSame(self::GRID[$key], implode(' ', $past), "roles past the role check of $key");
            }
        }
        $this->assertEqualsCanonicalizing(array_keys(self::GRID), $seen, 'every line of GRID is a route');
    }

    /** R8, Q2, Q5: a coordinator gets past the live routes' role check only to be sent to the draft. */
    public function test_a_coordinator_is_sent_to_the_draft_on_every_live_timetable_write(): void
    {
        $dept = Department::factory()->create(['code' => 'SE']);
        $this->asRole('coordinator', ['department_id' => $dept->id]);
        $toDraft = ['detail' => "A coordinator's changes go to the department's draft, which the HOD approves"];

        $this->postJson('/api/timetable', [])->assertForbidden()->assertExactJson($toDraft);
        $this->putJson('/api/timetable/999999', [])->assertForbidden()->assertExactJson($toDraft);
        $this->deleteJson('/api/timetable/999999')->assertForbidden()->assertExactJson($toDraft);
    }
}
