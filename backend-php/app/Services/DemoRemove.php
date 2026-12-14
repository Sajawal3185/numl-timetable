<?php

namespace App\Services;

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Takes the demo data (DemoSeed) off a database that now has real data: the demo
 * accounts, their made-up teacher records (Dr. Ahmed Raza, Ms. Sara Khan, ...),
 * the demo sections (BSSE-5A, BSSE-5B, BSCS-3A) with their timetable, swaps and
 * makeups, and the demo courses and rooms nothing real uses.
 *
 * Real data stays:
 *   - a demo course or room that a real class, exam paper, lecture or software
 *     tool uses (a department's file can use the code SE-311 too);
 *   - a demo teacher record that teaches outside the demo sections;
 *   - a demo account that uploaded, reviewed, decided or graded something real is
 *     switched off (is_active false, sessions ended), not deleted;
 *   - the demo admin only if no other active admin exists (nobody could log in
 *     to run the site otherwise).
 * Real students in a demo section are kept, with no section: My Timetable then
 * asks them to choose their real one (PUT /api/auth/me/section).
 *
 * Everything in one transaction. Safe to run again: it finds nothing the second time.
 */
final class DemoRemove
{
    /**
     * @return array<string, int|list<string>>
     */
    public static function run(): array
    {
        return DB::transaction(fn () => self::remove());
    }

    private static function remove(): array
    {
        $done = ['students_without_section' => 0, 'entries' => 0, 'swaps' => 0, 'makeups' => 0, 'notifications' => 0,
            'sections' => 0, 'teachers' => 0, 'courses' => 0, 'rooms' => 0, 'accounts_deleted' => [], 'accounts_switched_off' => [],
            'kept' => []];

        $sections = [];
        foreach (DemoSeed::SECTIONS as [$name, $dept]) {
            $id = DB::table('sections')->join('departments', 'departments.id', '=', 'sections.department_id')
                ->where('sections.name', $name)->where('departments.code', $dept)->value('sections.id');
            if ($id !== null) {
                $sections[] = (int) $id;
            }
        }
        $entries = DB::table('timetable_entries')->whereIn('section_id', $sections)->pluck('id')->all();

        // A demo teacher record that teaches a real class stays (and so does its account link).
        $teachers = [];
        foreach (DemoSeed::TEACHERS as [$name]) {
            foreach (DB::table('teachers')->whereRaw('LOWER(name) = ?', [mb_strtolower($name)])->pluck('id') as $id) {
                $real = DB::table('timetable_entries')->where('teacher_id', $id)->whereNotIn('section_id', $sections)->exists()
                    || DB::table('makeup_classes')->where('teacher_id', $id)->whereNotIn('section_id', $sections)->exists();
                $real ? $done['kept'][] = "teacher record $name (teaches real classes)" : $teachers[] = (int) $id;
            }
        }

        // Swaps first (they point at entries and teachers), then makeups, then the timetable.
        $done['swaps'] = DB::table('swap_requests')->where(fn ($q) => $q->whereIn('entry_id', $entries)
            ->orWhereIn('target_entry_id', $entries)->orWhereIn('requester_teacher_id', $teachers))->delete();
        $done['makeups'] = DB::table('makeup_classes')->where(fn ($q) => $q->whereIn('section_id', $sections)
            ->orWhereIn('teacher_id', $teachers))->delete();
        $done['entries'] = DB::table('timetable_entries')->whereIn('id', $entries)->delete();

        $demoIdentifiers = array_column(DemoSeed::USERS, 0);
        $done['students_without_section'] = DB::table('users')->whereIn('section_id', $sections)
            ->whereNotIn('identifier', $demoIdentifiers)->update(['section_id' => null]);
        if (Schema::hasTable('pending_signups')) {
            DB::table('pending_signups')->whereIn('section_id', $sections)->delete();
        }
        DB::table('users')->whereIn('section_id', $sections)->update(['section_id' => null]);   // the demo students, deleted below
        $done['sections'] = DB::table('sections')->whereIn('id', $sections)->delete();
        $done['teachers'] = DB::table('teachers')->whereIn('id', $teachers)->delete();

        $done['courses'] = self::deleteUnused('courses', array_column(DemoSeed::COURSES, 0), 'code',
            ['timetable_entries', 'makeup_classes', 'exam_papers', 'lecture_materials', 'software_resources'], $done['kept']);
        $done['rooms'] = self::deleteUnused('rooms', array_column(DemoSeed::ROOMS, 0), 'name',
            ['timetable_entries', 'makeup_classes'], $done['kept']);

        // ---- the accounts
        $otherAdmin = User::where('role', 'admin')->where('is_active', true)->whereNotIn('identifier', $demoIdentifiers)->exists();
        foreach (User::whereIn('identifier', $demoIdentifiers)->get() as $user) {
            if ($user->role === 'admin' && ! $otherAdmin) {
                $done['kept'][] = "account {$user->identifier} (the only active admin: make your own with admin:create first)";

                continue;
            }
            DB::table('teachers')->where('user_id', $user->id)->update(['user_id' => null]);
            $done['notifications'] += DB::table('notifications')->where('user_id', $user->id)->delete();
            if (self::ownsRealRecords($user->id)) {
                $user->forceFill(['is_active' => false, 'token_version' => (int) $user->token_version + 1])->save();
                $done['accounts_switched_off'][] = $user->identifier;
            } else {
                DB::table('makeup_classes')->where('created_by', $user->id)->update(['created_by' => null]);
                $user->delete();
                $done['accounts_deleted'][] = $user->identifier;
            }
        }

        return $done;
    }

    /** Uploads, reviews, decisions, grades or events: records a person made, kept with their author. */
    private static function ownsRealRecords(int $userId): bool
    {
        $refs = [['exam_papers', 'uploaded_by'], ['lecture_materials', 'uploaded_by'], ['exam_papers', 'reviewed_by'],
            ['lecture_materials', 'reviewed_by'], ['grade_records', 'user_id'], ['events', 'created_by'], ['swap_requests', 'decided_by']];
        foreach ($refs as [$table, $column]) {
            if (Schema::hasColumn($table, $column) && DB::table($table)->where($column, $userId)->exists()) {
                return true;
            }
        }

        return false;
    }

    /**
     * Deletes the rows named $names (in $column) that no table in $usedBy points at.
     *
     * @param  list<string>  $kept  gets one line per row that stays
     */
    private static function deleteUnused(string $table, array $names, string $column, array $usedBy, array &$kept): int
    {
        $deleted = 0;
        $key = $table === 'courses' ? 'course_id' : 'room_id';
        foreach (DB::table($table)->whereIn($column, $names)->get(['id', $column]) as $row) {
            $users = array_filter($usedBy, fn ($t) => Schema::hasColumn($t, $key) && DB::table($t)->where($key, $row->id)->exists());
            if ($users !== []) {
                $kept[] = rtrim($table, 's')." {$row->$column} (used by ".implode(', ', $users).')';

                continue;
            }
            $deleted += DB::table($table)->where('id', $row->id)->delete();
        }

        return $deleted;
    }
}
