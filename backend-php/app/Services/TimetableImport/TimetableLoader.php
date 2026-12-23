<?php

namespace App\Services\TimetableImport;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableDraft;
use App\Models\TimetableDraftEntry;
use App\Models\TimetableEntry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * Stage 3 of timetable_import.py (load_rows): writes checked rows into the
 * core tables. It splits each row into its section, course, teacher and room,
 * finds each one by name (ignoring case) or creates it, then adds the
 * timetable entry. Run it inside a transaction; the controller does.
 *
 * Importing the same file again is safe: an identical entry is skipped.
 *
 * With a draft (a coordinator's upload, web_hod.docx R8) the classes go to the
 * draft instead of live, and "already there" means already in the draft. The
 * sections, courses, teachers and rooms the file names are created all the
 * same: the draft's classes point at them.
 *
 * It works in sets, not row by row: every name the file uses is looked up in
 * a few queries, the missing ones are inserted together, and so are the new
 * entries. Row by row, a department's PDF (about 600 classes) took about 1,800
 * queries. Each one goes from Render to Aiven and back, so the save took more
 * than two minutes, the browser gave up and nothing was saved. Now it is
 * about 20 queries, however long the file.
 */
final class TimetableLoader
{
    private const EMPTY_NAMES = ['', 'tba', 'tbd', 'n/a', '-'];

    /** Rows per INSERT, and values per "IN (...)": well under MySQL's and SQLite's limits. */
    private const CHUNK = 200;

    /** @param list<TimetableRow> $rows */
    public static function load(array $rows, string $departmentCode, ?TimetableDraft $draft = null): LoadSummary
    {
        $summary = new LoadSummary;
        $code = strtoupper(trim($departmentCode));

        $dept = self::findByName(Department::query(), 'code', [mb_strtolower($code)])[mb_strtolower($code)] ?? null;
        if ($dept === null) {
            $dept = Department::create(['code' => $code, 'name' => $code]);
            $summary->departmentsCreated++;
        }

        // The names the file uses, by lowercase key, keeping the first spelling met.
        $sectionNames = $codes = $titles = $teacherNames = $roomNames = [];
        foreach ($rows as $row) {
            $sectionNames[mb_strtolower($row->section)] ??= $row->section;
            if ($row->courseCode !== '') {
                $codes[mb_strtolower($row->courseCode)] ??= $row;
            } else {
                $titles[mb_strtolower($row->courseTitle)] ??= $row;
            }
            if (self::named($row->teacher)) {
                $teacherNames[mb_strtolower(trim($row->teacher))] ??= trim($row->teacher);
            }
            if (self::named($row->room)) {
                $roomNames[mb_strtolower($row->room)] ??= $row->room;
            }
        }

        $sections = self::sections($sectionNames, $dept, $summary);
        $courses = self::courses($codes, $titles, $dept, $summary);
        $teachers = self::teachers($teacherNames, $dept, $summary);
        $rooms = self::rooms($roomNames, $dept, $summary);

        // The entries already there for these sections, then the new ones in a few INSERTs.
        $taken = [];
        $sectionIds = array_map(fn ($s) => $s->id, array_values($sections));
        $existing = $draft ? $draft->entries()->getQuery() : TimetableEntry::query();
        foreach (array_chunk($sectionIds, self::CHUNK) as $ids) {
            foreach ((clone $existing)->whereIn('section_id', $ids)->get(['section_id', 'course_id', 'day_of_week', 'start_time', 'end_time', 'group_label']) as $e) {
                $taken[self::entryKey($e->section_id, $e->course_id, $e->day_of_week, $e->start_time, $e->end_time, (string) $e->group_label)] = true;
            }
        }

        $new = [];
        foreach ($rows as $row) {
            $sectionId = $sections[mb_strtolower($row->section)]->id;
            $courseId = $courses[mb_strtolower($row->courseCode !== '' ? $row->courseCode : $row->courseTitle)]->id;
            $key = self::entryKey($sectionId, $courseId, $row->day, $row->startTime, $row->endTime, $row->groupLabel);
            if (isset($taken[$key])) {
                $summary->entriesSkippedExisting++;

                continue;
            }
            $taken[$key] = true;   // the same class twice in this file: the second is skipped too
            $new[] = [
                'section_id' => $sectionId, 'course_id' => $courseId,
                'teacher_id' => self::named($row->teacher) ? $teachers[mb_strtolower(trim($row->teacher))]->id : null,
                'room_id' => self::named($row->room) ? $rooms[mb_strtolower($row->room)]->id : null,
                'day_of_week' => $row->day, 'start_time' => $row->startTime, 'end_time' => $row->endTime,
                'group_label' => $row->groupLabel,   // part of the table's unique key
            ];
        }
        foreach (array_chunk($new, self::CHUNK) as $chunk) {
            if ($draft) {
                TimetableDraftEntry::insert(array_map(fn ($e) => [...$e, 'draft_id' => $draft->id, 'source' => 'import'], $chunk));
            } else {
                TimetableEntry::insert($chunk);   // term and created_at take the table's defaults, as create() did
            }
        }
        $summary->entriesCreated = count($new);

        return $summary;
    }

    /** @return array<string, Section> */
    private static function sections(array $names, Department $dept, LoadSummary $summary): array
    {
        $found = self::findByName(Section::where('department_id', $dept->id), 'name', array_keys($names));
        $missing = array_diff_key($names, $found);
        if ($missing !== []) {
            self::insert(Section::class, array_map(fn ($n) => ['name' => $n, 'department_id' => $dept->id], array_values($missing)));
            $found += self::findByName(Section::where('department_id', $dept->id), 'name', array_keys($missing));
            $summary->sectionsCreated = count($missing);
        }

        return $found;
    }

    /**
     * A code is looked up in every department (like Python); a bare title only in this one.
     *
     * @param  array<string, TimetableRow>  $codes  lowercase code -> its first row
     * @param  array<string, TimetableRow>  $titles  lowercase title -> its first row (rows with no code)
     * @return array<string, Course> by lowercase code, or lowercase title for a row with no code
     */
    private static function courses(array $codes, array $titles, Department $dept, LoadSummary $summary): array
    {
        $byCode = self::findByName(Course::query(), 'code', array_keys($codes));
        $byTitle = self::findByName(Course::where('department_id', $dept->id), 'title', array_keys($titles));

        $taken = [];   // this department's codes, lowercase, for madeUpCode()
        foreach (Course::where('department_id', $dept->id)->pluck('code') as $c) {
            $taken[mb_strtolower($c)] = true;
        }
        $newRows = [];
        foreach (array_diff_key($codes, $byCode) as $key => $row) {
            $newRows[] = ['code' => $row->courseCode, 'title' => $row->courseTitle, 'department_id' => $dept->id];
            $taken[$key] = true;
        }
        $madeUp = [];   // lowercase title -> the code made for it
        foreach (array_diff_key($titles, $byTitle) as $key => $row) {
            $madeUp[$key] = self::madeUpCode($row->courseTitle, $taken);
            $newRows[] = ['code' => $madeUp[$key], 'title' => $row->courseTitle, 'department_id' => $dept->id];
        }
        if ($newRows !== []) {
            self::insert(Course::class, $newRows);
            $created = self::findByName(Course::where('department_id', $dept->id), 'code', array_map(fn ($r) => mb_strtolower($r['code']), $newRows));
            foreach (array_diff_key($codes, $byCode) as $key => $row) {
                $byCode[$key] = $created[$key];
            }
            foreach ($madeUp as $key => $newCode) {
                $byTitle[$key] = $created[mb_strtolower($newCode)];
            }
            $summary->coursesCreated = count($newRows);
        }

        return $byCode + $byTitle;
    }

    /**
     * This department's teacher first, then one with no department, then another
     * department's: a teacher may teach another department's sections (the same
     * order as Teacher::bestMatch).
     *
     * @return array<string, Teacher>
     */
    private static function teachers(array $names, Department $dept, LoadSummary $summary): array
    {
        $find = function (array $keys) use ($dept): array {
            $best = [];
            foreach (array_chunk($keys, self::CHUNK) as $chunk) {
                $list = Teacher::whereRaw('LOWER(name) IN ('.implode(',', array_fill(0, count($chunk), '?')).')', $chunk)->orderBy('id')->get();
                foreach ($list as $t) {
                    $key = mb_strtolower(trim($t->name));
                    $rank = $t->department_id === $dept->id ? 0 : ($t->department_id === null ? 1 : 2);
                    if (! isset($best[$key]) || $rank < $best[$key][0]) {   // ordered by id: the first of each rank wins
                        $best[$key] = [$rank, $t];
                    }
                }
            }

            return array_map(fn ($b) => $b[1], $best);
        };

        $found = $find(array_keys($names));
        $missing = array_diff_key($names, $found);
        if ($missing !== []) {
            self::insert(Teacher::class, array_map(fn ($n) => ['name' => $n, 'department_id' => $dept->id], array_values($missing)));
            $found += $find(array_keys($missing));
            $summary->teachersCreated = count($missing);
        }

        return $found;
    }

    /** @return array<string, Room> */
    private static function rooms(array $names, Department $dept, LoadSummary $summary): array
    {
        $found = self::findByName(Room::query(), 'name', array_keys($names));
        $missing = array_diff_key($names, $found);
        if ($missing !== []) {
            // The file has no capacity: store NULL (unknown), never a made-up number.
            // The makeup solver skips such rooms until someone sets it (PUT /api/rooms/{id}).
            // A new room is the importing department's, so its HOD or coordinator
            // can set that; an admin makes it shared if other departments use it too.
            self::insert(Room::class, array_map(fn ($n) => ['name' => $n, 'department_id' => $dept->id], array_values($missing)));
            $found += self::findByName(Room::query(), 'name', array_keys($missing));
            $summary->roomsCreated = array_values($missing);
        }

        return $found;
    }

    /**
     * A code for a course that has only a title: its letters and digits, at most
     * 20. Different titles can give the same code ("Digital Logic Design" and
     * "Digital Logic & Design", or two long titles cut at 20), and codes are
     * unique per department, so a taken code gets -2, -3, ... (Python crashes here.)
     *
     * @param  array<string, true>  $taken  this department's codes, lowercase; the new one is added
     */
    private static function madeUpCode(string $title, array &$taken): string
    {
        $base = substr(strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $title)), 0, 20) ?: 'COURSE';
        $code = $base;
        for ($n = 2; isset($taken[mb_strtolower($code)]); $n++) {
            $code = substr($base, 0, 20 - strlen("-$n"))."-$n";
        }
        $taken[mb_strtolower($code)] = true;

        return $code;
    }

    private static function named(string $name): bool
    {
        return ! in_array(mb_strtolower(trim($name)), self::EMPTY_NAMES, true);
    }

    private static function entryKey(int $sectionId, int $courseId, string $day, string $start, string $end, string $group): string
    {
        // MySQL gives TIME back as "08:00:00"; keep "HH:MM:SS" either way
        return implode("\0", [$sectionId, $courseId, $day, substr($start, 0, 8), substr($end, 0, 8), $group]);
    }

    /** @param class-string<Model> $model */
    private static function insert(string $model, array $rows): void
    {
        foreach (array_chunk($rows, self::CHUNK) as $chunk) {
            $model::insert($chunk);   // created_at takes the column's default
        }
    }

    /**
     * The rows whose $column equals one of $keys ignoring case, as lowercase
     * value -> the first such row (Python's _ci_first, for many names at once).
     *
     * @param  list<string>  $keys  lowercase
     * @return array<string, Model>
     */
    private static function findByName(Builder $query, string $column, array $keys): array
    {
        $found = [];
        foreach (array_chunk(array_values(array_unique($keys)), self::CHUNK) as $chunk) {
            $list = (clone $query)->whereRaw("LOWER($column) IN (".implode(',', array_fill(0, count($chunk), '?')).')', $chunk)->orderBy('id')->get();
            foreach ($list as $model) {
                $found[mb_strtolower($model->$column)] ??= $model;
            }
        }

        return $found;
    }
}
