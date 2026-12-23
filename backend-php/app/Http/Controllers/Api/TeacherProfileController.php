<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\Security;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class TeacherProfileController extends Controller
{
    /**
     * Show the logged-in teacher's own profile.
     */
    public function show(Request $request): JsonResponse
    {
        $user = $request->user();
        $user->loadMissing('teacher');

        return response()->json([
            'id' => $user->id,
            'name' => $user->name,
            'email' => $user->email ?? $user->teacher?->email,
            'identifier' => $user->identifier,
            'role' => $user->role,
            'department_id' => $user->department_id,
            'teacher_id' => $user->teacher?->id,
        ]);
    }

    /**
     * Update the logged-in teacher's name.
     */
    public function update(Request $request): JsonResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:100'],
        ]);

        $user = $request->user();
        $name = trim($data['name']);

        if ($name === '') {
            abort(422, 'Name cannot be empty.');
        }

        // Only the account's name changes. The linked teacher record keeps the
        // name the timetable sheet uses: a timetable upload finds teachers by
        // that exact name, so renaming it would give the teacher's classes to
        // a new record with no login.
        $user->forceFill(['name' => $name])->save();

        $user->refresh();
        $user->loadMissing('teacher');

        return response()->json([
            'message' => 'Profile updated successfully.',
            'profile' => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email ?? $user->teacher?->email,
                'identifier' => $user->identifier,
                'role' => $user->role,
                'department_id' => $user->department_id,
                'teacher_id' => $user->teacher?->id,
            ],
        ]);
    }

    /**
     * Change the logged-in teacher's password.
     */
    public function changePassword(Request $request): JsonResponse
    {
        $user = $request->user();

        $data = $request->validate([
            'current_password' => ['required', 'string'],
            'new_password' => array_merge(
                Security::passwordRules($user->role),
                ['confirmed', 'different:current_password']
            ),
        ]);

        if (! Security::verifyPassword($data['current_password'], $user->password_hash)) {
            abort(422, 'Current password is incorrect.');
        }

        DB::transaction(function () use ($user, $data) {
            $user->forceFill([
                'password_hash' => Security::hashPassword($data['new_password']),
                'token_version' => (int) $user->token_version + 1,
            ])->save();
        });

        return response()->json([
            'message' => 'Password changed successfully. Please log in again.',
        ]);
    }
}