<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * The CHECK constraints the migrations add on MySQL (Aiven, and CI's MySQL job).
 * SQLite can't add them after CREATE TABLE, so there these tests are skipped.
 * Rows go in with DB::table, past the models, the way a bad copy or a bug would.
 */
class CheckConstraintsTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        if (DB::getDriverName() !== 'mysql') {
            $this->markTestSkipped('CHECK constraints exist on MySQL only (CI runs them in the mysql job).');
        }
    }

    public function test_valid_rows_go_in(): void
    {
        $this->insertSection(1);
        $this->insertSection(null);
        foreach (['student', 'teacher', 'hod', 'coordinator', 'admin'] as $role) {
            $this->insertUser($role);
        }

        $this->assertSame(5, DB::table('users')->count());
    }

    #[DataProvider('badStudentCounts')]
    public function test_student_count_must_be_positive(int $count): void
    {
        $this->expectViolation('ck_sections_student_count_positive');
        $this->insertSection($count);
    }

    public static function badStudentCounts(): array
    {
        return ['zero' => [0], 'negative' => [-5]];
    }

    #[DataProvider('badRoles')]
    public function test_role_must_be_a_known_lowercase_role(string $role): void
    {
        $this->expectViolation('ck_users_user_role_lowercase');
        $this->insertUser($role);
    }

    public static function badRoles(): array
    {
        // 'Admin' is the case-sensitivity check: the default collation alone would let it in.
        return ['unknown' => ['x'], 'capitalised' => ['Admin'], 'upper' => ['HOD'], 'upper coordinator' => ['Coordinator'], 'empty' => ['']];
    }

    /** web_hod.docx R37, R38 (2026_12_18_000002): a makeup is requested, then scheduled or rejected. */
    public function test_makeup_requests_and_rejections_go_in(): void
    {
        foreach (['requested', 'scheduled', 'rejected', 'cancelled'] as $status) {
            $this->insertMakeup($status);
        }

        $this->assertSame(4, DB::table('makeup_classes')->count());
    }

    #[DataProvider('badMakeupStatuses')]
    public function test_makeup_status_must_be_a_known_lowercase_status(string $status): void
    {
        $this->expectViolation('ck_makeup_classes_makeup_status_lowercase');
        $this->insertMakeup($status);
    }

    public static function badMakeupStatuses(): array
    {
        return ['capitalised' => ['Requested'], 'unknown' => ['approved'], 'empty' => ['']];
    }

    /** R8-R20 (2026_12_18_000003): the drafts' own CHECKs. */
    public function test_draft_rows_go_in(): void
    {
        $draft = $this->insertDraft('draft');
        foreach (['pending', 'rejected', 'approved', 'discarded'] as $status) {
            $this->insertDraft($status);
        }
        foreach (['live', 'import', 'edit'] as $i => $source) {
            $this->insertDraftEntry($draft, ['source' => $source, 'start_time' => sprintf('%02d:00:00', 8 + $i), 'end_time' => sprintf('%02d:50:00', 8 + $i)]);
        }

        $this->assertSame(5, DB::table('timetable_drafts')->count());
        $this->assertSame(3, DB::table('timetable_draft_entries')->count());
    }

    #[DataProvider('badDraftStatuses')]
    public function test_draft_status_must_be_a_known_lowercase_status(string $status): void
    {
        $this->expectViolation('ck_timetable_drafts_status');
        $this->insertDraft($status);
    }

    public static function badDraftStatuses(): array
    {
        return ['capitalised' => ['Pending'], 'unknown' => ['published'], 'open is a filter, not a status' => ['open']];
    }

    #[DataProvider('badDraftEntries')]
    public function test_a_draft_class_needs_a_known_source_a_weekday_and_an_end_after_its_start(array $fields, string $constraint): void
    {
        $draft = $this->insertDraft('draft');
        $this->expectViolation($constraint);
        $this->insertDraftEntry($draft, $fields);
    }

    public static function badDraftEntries(): array
    {
        return [
            'source' => [['source' => 'Live'], 'ck_draft_entries_source'],
            'weekday' => [['day_of_week' => 'monday'], 'ck_draft_entries_weekday'],
            'no length' => [['start_time' => '09:00:00', 'end_time' => '09:00:00'], 'ck_draft_entries_end_after_start'],
            'backwards' => [['start_time' => '10:00:00', 'end_time' => '09:00:00'], 'ck_draft_entries_end_after_start'],
        ];
    }

    private function insertMakeup(string $status): void
    {
        static $hour = 7;
        $section = Section::factory()->create();
        $hour++;
        DB::table('makeup_classes')->insert([
            'course_id' => Course::factory()->create()->id, 'section_id' => $section->id,
            'teacher_id' => Teacher::factory()->create()->id, 'room_id' => Room::factory()->create()->id,
            'day_of_week' => 'Monday', 'start_time' => sprintf('%02d:00:00', $hour), 'end_time' => sprintf('%02d:50:00', $hour),
            'status' => $status,
        ]);
    }

    private function insertDraft(string $status): int
    {
        return DB::table('timetable_drafts')->insertGetId([
            'department_id' => Department::factory()->create()->id, 'status' => $status, 'base_fingerprint' => str_repeat('0', 64),
        ]);
    }

    private function insertDraftEntry(int $draftId, array $fields): void
    {
        DB::table('timetable_draft_entries')->insert([
            'draft_id' => $draftId, 'source' => 'live', 'section_id' => Section::factory()->create()->id,
            'course_id' => Course::factory()->create()->id, 'day_of_week' => 'Monday',
            'start_time' => '08:00:00', 'end_time' => '08:50:00', ...$fields,
        ]);
    }

    private function expectViolation(string $constraint): void
    {
        $this->expectException(QueryException::class);
        // MySQL error 3819: "Check constraint '<name>' is violated."
        $this->expectExceptionMessageMatches("/3819.*$constraint/s");
    }

    private function insertSection(?int $studentCount): void
    {
        static $n = 0;
        DB::table('sections')->insert([
            'name' => 'S'.++$n, 'department_id' => Department::factory()->create()->id,
            'student_count' => $studentCount,
        ]);
    }

    private function insertUser(string $role): void
    {
        DB::table('users')->insert(['name' => 'X', 'identifier' => 'u-'.uniqid(), 'role' => $role]);
    }
}
