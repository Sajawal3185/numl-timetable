<?php
namespace Tests\Feature;

use App\Models\Department;
use App\Models\Teacher;
use App\Models\User;
use App\Services\Security;
use Database\Factories\UserFactory;
use Tests\TestCase;

class TeacherProfileApiTest extends TestCase
{
    private User $teacher;
    private Department $department;

    protected function setUp(): void
    {
        parent::setUp();

        $this->department = Department::factory()->create([
            'name' => 'SoftwareEngineering',
            'code' => 'SE',
        ]);

        $this->teacher = User::factory()->role('teacher')->create([
            'name' => 'Dr. Ali',
            'identifier' => 't-ali',
            'department_id' => $this->department->id,
        ]);

        Teacher::factory()->create([
            'name' => 'Dr. Ali',
            'user_id' => $this->teacher->id,
            'department_id' => $this->department->id,
        ]);
    }

    // ---------------------------------------------------------
    // VIEW PROFILE
    // ---------------------------------------------------------

    public function test_teacher_can_view_own_profile(): void
    {
        $this->asUser($this->teacher)
            ->getJson('/api/teacher/profile')
            ->assertOk()
            ->assertJsonPath('name', 'Dr. Ali')
            ->assertJsonPath('identifier', 't-ali')
            ->assertJsonPath('role', 'teacher')
            ->assertJsonPath('department_id', $this->department->id);
    }

    // ---------------------------------------------------------
    // UPDATE PROFILE
    // ---------------------------------------------------------

    public function test_teacher_can_update_own_name(): void
    {
        $this->asUser($this->teacher)
            ->putJson('/api/teacher/profile', [
                'name' => 'Dr. Ahmed',
            ])
            ->assertOk()
            ->assertJsonPath('profile.name', 'Dr. Ahmed');

        $this->assertDatabaseHas('users', [
            'id' => $this->teacher->id,
            'name' => 'Dr. Ahmed',
        ]);

        // The teacher record keeps the timetable's name, so the next upload still finds it.
        $this->assertDatabaseHas('teachers', [
            'user_id' => $this->teacher->id,
            'name' => 'Dr. Ali',
        ]);
    }

    public function test_empty_name_is_rejected(): void
    {
        $this->asUser($this->teacher)
            ->putJson('/api/teacher/profile', [
                'name' => '   ',
            ])
            ->assertStatus(422);
    }

    public function test_name_longer_than_100_characters_is_rejected(): void
    {
        $this->asUser($this->teacher)
            ->putJson('/api/teacher/profile', [
                'name' => str_repeat('A', 101),
            ])
            ->assertStatus(422);
    }

    public function test_profile_update_does_not_change_read_only_fields(): void
    {
        $this->asUser($this->teacher)
            ->putJson('/api/teacher/profile', [
                'name' => 'Dr. Ahmed',
                'email' => 'changed@example.com',
                'identifier' => 't-changed',
                'role' => 'admin',
                'department_id' => 999,
            ])
            ->assertOk();

        $this->assertDatabaseHas('users', [
            'id' => $this->teacher->id,
            'name' => 'Dr. Ahmed',
            'identifier' => 't-ali',
            'role' => 'teacher',
            'department_id' => $this->department->id,
        ]);
    }

    // ---------------------------------------------------------
    // ACCESS CONTROL
    // ---------------------------------------------------------

    public function test_non_teacher_roles_cannot_access_teacher_profile(): void
    {
        foreach (['student', 'hod', 'admin'] as $role) {
            $user = User::factory()->role($role)->create();

            $this->withToken($this->tokenFor($user))
                ->getJson('/api/teacher/profile')
                ->assertForbidden();
        }
    }

    public function test_unauthenticated_user_cannot_access_teacher_profile(): void
    {
        $this->getJson('/api/teacher/profile')
            ->assertUnauthorized();
    }

    // ---------------------------------------------------------
    // CHANGE PASSWORD
    // ---------------------------------------------------------

    public function test_teacher_cannot_change_password_with_wrong_current_password(): void
    {
        $oldHash = $this->teacher->password_hash;

        $this->asUser($this->teacher)
            ->postJson('/api/teacher/profile/password', [
                'current_password' => 'wrong-password',
                'new_password' => 'new-password-123',
                'new_password_confirmation' => 'new-password-123',
            ])
            ->assertStatus(422);

        $this->assertSame(
            $oldHash,
            $this->teacher->fresh()->password_hash
        );
    }

    public function test_teacher_cannot_set_password_shorter_than_8_characters(): void
    {
        $this->asUser($this->teacher)
            ->postJson('/api/teacher/profile/password', [
                'current_password' => UserFactory::PASSWORD,
                'new_password' => 'short',
                'new_password_confirmation' => 'short',
            ])
            ->assertStatus(422);
    }

    public function test_teacher_cannot_set_password_without_matching_confirmation(): void
    {
        $this->asUser($this->teacher)
            ->postJson('/api/teacher/profile/password', [
                'current_password' => UserFactory::PASSWORD,
                'new_password' => 'new-password-123',
                'new_password_confirmation' => 'different-password-123',
            ])
            ->assertStatus(422);
    }

    public function test_teacher_can_change_password_and_old_token_becomes_invalid(): void
    {
        $oldToken = $this->tokenFor($this->teacher);

        $this->withToken($oldToken)
            ->postJson('/api/teacher/profile/password', [
                'current_password' => UserFactory::PASSWORD,
                'new_password' => 'new-password-123',
                'new_password_confirmation' => 'new-password-123',
            ])
            ->assertOk()
            ->assertJsonPath(
                'message',
                'Password changed successfully. Please log in again.'
            );

        $this->assertTrue(
            Security::verifyPassword(
                'new-password-123',
                $this->teacher->fresh()->password_hash
            )
        );

        $this->withToken($oldToken)
            ->getJson('/api/teacher/profile')
            ->assertUnauthorized();
    }
}
