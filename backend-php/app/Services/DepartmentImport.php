<?php

namespace App\Services;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Services\TimetableImport\ImportIssue;
use App\Services\TimetableImport\Sheet;
use App\Support\Roles;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * A department's lists from a file (decided 3 Dec): teachers, courses, sections
 * or rooms, one kind per upload, read by SheetReader (.xlsx, .xls, .csv, .pdf).
 *
 * The first row with the needed column names is the header; the columns may be
 * in any order and other columns are ignored (COLUMNS lists the names it knows).
 * A row adds what is missing and updates what is there; an empty cell never
 * clears a value. A row with a problem is skipped and reported; the rest are
 * saved, all in one transaction. A dry run does the same and rolls it back, so
 * its counts are exactly what saving would do.
 *
 *   teachers  name, email?        matched by name (Teacher::bestMatch: this
 *                                 department's first, then one with none; only
 *                                 another department's is refused). The email
 *                                 (name@numl.edu.pk) links the record to that
 *                                 teacher's account, now if they have one, or when
 *                                 they sign up (Teacher::linkByEmail, same rules).
 *   courses   code, title, credit_hours?, lab?        matched by code in the department
 *   sections  name, semester?, student_count?         matched by name in the department
 *   rooms     name, capacity?, type?, building?       matched by name. A room of
 *                                 another department is refused; a shared room
 *                                 only an admin can give to a department, and the
 *                                 report's `notes` says so for each (shown in the
 *                                 check, before anything is saved).
 *
 * At most MAX_ROWS data rows per file (422 above that).
 */
final class DepartmentImport
{
    public const KINDS = ['teachers', 'courses', 'sections', 'rooms'];

    public const STAFF_EMAIL_DOMAIN = 'numl.edu.pk';

    /** kind => column => header names it is recognised by (lowercase, no dots or colons). */
    public const COLUMNS = [
        'teachers' => [
            'name' => ['name', 'teacher', 'teacher name', 'instructor', 'instructor name', 'faculty', 'faculty member'],
            'email' => ['email', 'e-mail', 'email address', 'numl email', 'official email'],
        ],
        'courses' => [
            'code' => ['code', 'course code', 'course no', 'course number', 'course id'],
            'title' => ['title', 'course title', 'course name', 'name', 'course'],
            'credit_hours' => ['credit hours', 'credit hrs', 'credits', 'credit', 'cr hrs', 'cr', 'ch'],
            'is_lab' => ['lab', 'is lab', 'type', 'course type'],
        ],
        'sections' => [
            'name' => ['section', 'name', 'section name', 'class', 'batch'],
            'semester' => ['semester', 'sem'],
            'student_count' => ['students', 'student count', 'no of students', 'number of students', 'strength', 'enrolled', 'size'],
        ],
        'rooms' => [
            'name' => ['room', 'name', 'room name', 'room no', 'room number'],
            'capacity' => ['capacity', 'seats', 'size'],
            'room_type' => ['type', 'room type', 'lab'],
            'building' => ['building', 'block'],
        ],
    ];

    /** Columns the header must have. */
    private const REQUIRED = ['teachers' => ['name'], 'courses' => ['code', 'title'], 'sections' => ['name'], 'rooms' => ['name']];

    private const PREVIEW_ROWS = 25;

    /** A department's list is a few hundred rows; more is the wrong file. */
    public const MAX_ROWS = 2000;

    /** The header is looked for in this many rows at the top of a sheet. */
    private const HEADER_SEARCH_ROWS = 10;

    private const YES = ['yes', 'y', 'true', '1', 'lab', 'x', 'practical'];

    private const NO = ['no', 'n', 'false', '0', 'lecture', 'theory', 'class', 'classroom'];

    /** Words that make a type a lab, or a lecture room ("Computer Lab 2", "Lecture Hall"). */
    private const LAB_WORD = '/\b(lab|labs|laboratory|practical)\b/u';

    private const LECTURE_WORD = '/\b(lecture|theory|class|classroom|hall|seminar|auditorium|room)\b/u';

    /** @var list<ImportIssue> */
    private array $issues = [];

    private array $counts = ['created' => 0, 'updated' => 0, 'unchanged' => 0, 'linked' => 0];

    /** @var list<string> things the person should know before saving; nothing was skipped for them */
    private array $notes = [];

    private function __construct(private string $kind, private Department $dept, private User $actor) {}

    /**
     * @param  list<Sheet>  $sheets
     * @return array the report the endpoint sends
     */
    public static function run(string $kind, Department $dept, array $sheets, User $actor, bool $dryRun): array
    {
        $import = new self($kind, $dept, $actor);
        [$rows, $read, $skipped] = $import->rows($sheets);
        if (count($rows) > self::MAX_ROWS) {
            abort(422, 'The file has '.count($rows).' rows; a department list takes at most '.self::MAX_ROWS.'. Is it the right file?');
        }

        DB::beginTransaction();
        try {
            $seen = [];
            foreach ($rows as [$sheet, $rowNo, $row]) {
                $key = mb_strtolower($row[self::REQUIRED[$kind][0]] ?? '');
                if ($key !== '' && isset($seen[$key])) {
                    $import->issue($sheet, $rowNo, "Same {$import->noun()} as row {$seen[$key]}: skipped");

                    continue;
                }
                $seen[$key] = $rowNo;
                $import->{$kind}($sheet, $rowNo, $row);
            }
            $dryRun ? DB::rollBack() : DB::commit();
        } catch (Throwable $e) {
            DB::rollBack();
            throw $e;
        }

        return [
            'kind' => $kind,
            'department_id' => $dept->id,
            'department_code' => $dept->code,
            'dry_run' => $dryRun,
            'sheets_read' => $read,
            'sheets_skipped' => $skipped,
            'rows_read' => count($rows),
            ...$import->counts,
            'issues' => array_map(fn (ImportIssue $i) => $i->toArray(), $import->issues),
            'notes' => $import->notes,
            'preview' => array_map(fn ($r) => $r[2], array_slice($rows, 0, self::PREVIEW_ROWS)),
        ];
    }

    // ------------------------------------------------------------ reading the file

    /**
     * Every data row as [sheet, row number (1-based), [column => text]]. A sheet
     * with no header of its own takes the previous sheet's if it is as wide (a
     * PDF's second page usually has no header row).
     *
     * @param  list<Sheet>  $sheets
     */
    private function rows(array $sheets): array
    {
        $rows = $read = $skipped = [];
        $header = null;   // [column => index]
        foreach ($sheets as $sheet) {
            [$found, $headerRow] = $this->findHeader($sheet->cells);
            if ($found !== null) {
                $this->refuseOtherKind($sheet->cells[$headerRow]);
                $header = $found;
            } elseif ($header === null || ! $this->wideEnough($sheet->cells, $header)) {
                $skipped[] = $sheet->name;

                continue;
            }
            $read[] = $sheet->name;

            foreach ($sheet->cells as $i => $cells) {
                if ($found !== null && $i <= $headerRow) {
                    continue;
                }
                $row = [];
                foreach ($header as $column => $index) {
                    $row[$column] = trim(preg_replace('/\s+/', ' ', (string) ($cells[$index] ?? '')));
                }
                if (implode('', $row) === '' || $this->findHeader([$cells])[0] !== null) {
                    continue;   // a blank row, or the header again on a later page
                }
                $rows[] = [$sheet->name, $i + 1, $row];
            }
        }
        if ($rows === [] && $read === []) {
            $this->issue($sheets[0]->name ?? 'file', 1, 'No header row found: near the top, a row needs a column called '
                .implode(' and ', array_map(fn ($c) => '"'.self::COLUMNS[$this->kind][$c][0].'"', self::REQUIRED[$this->kind])));
        }

        return [$rows, $read, $skipped];
    }

    /**
     * [column => index, the header's row index], or [null, null]. Of the rows near
     * the top that have the needed columns, the one that names the most columns:
     * a title row like "Faculty" can name one column, the real header names more.
     */
    private function findHeader(array $cells, ?string $kind = null): array
    {
        $kind ??= $this->kind;
        $best = [null, null];
        foreach (array_slice($cells, 0, self::HEADER_SEARCH_ROWS) as $r => $row) {
            $map = [];
            foreach ($row as $c => $text) {
                $name = trim(preg_replace('/[\s._:]+/', ' ', mb_strtolower((string) $text)));
                foreach (self::COLUMNS[$kind] as $column => $aliases) {
                    if (! isset($map[$column]) && in_array($name, $aliases, true)) {
                        $map[$column] = $c;
                        break;
                    }
                }
            }
            if (array_diff(self::REQUIRED[$kind], array_keys($map)) === []
                && ($best[0] === null || count($map) > count($best[0]))) {
                $best = [$map, $r];
            }
        }

        return $best;
    }

    /** What each kind is called in the message to the uploader. */
    private const LABELS = ['teachers' => 'teachers', 'courses' => 'courses', 'sections' => 'sections', 'rooms' => 'rooms'];

    /**
     * "Name" alone fits teachers, sections and rooms, so a teachers file picked as
     * "Sections list" would find its header and import every teacher as a section.
     * Look at the header row that was found: if another kind recognises more of its
     * columns (and has all of its own required ones), this is that kind's file.
     * A tie is accepted, so a file that suits the picked kind never gets refused.
     *
     * @param  list<mixed>  $headerCells
     */
    private function refuseOtherKind(array $headerCells): void
    {
        $mine = count($this->findHeader([$headerCells])[0] ?? []);
        $best = null;
        $bestCount = $mine;
        foreach (self::KINDS as $other) {
            if ($other === $this->kind) {
                continue;
            }
            $count = count($this->findHeader([$headerCells], $other)[0] ?? []);
            if ($count > $bestCount) {
                [$best, $bestCount] = [$other, $count];
            }
        }
        if ($best !== null) {
            abort(422, 'This file looks like a '.self::LABELS[$best].' list, not a '.self::LABELS[$this->kind]
                .' list. Pick "'.ucfirst(self::LABELS[$best]).' list" in the dropdown, or choose the right file.');
        }
    }

    private function wideEnough(array $cells, array $header): bool
    {
        $widest = max(array_map('count', $cells ?: [[]]));

        return $widest > max($header);
    }

    // ------------------------------------------------------------ one row of each kind

    private function teachers(string $sheet, int $rowNo, array $r): void
    {
        $name = $r['name'];
        $email = mb_strtolower($r['email'] ?? '');
        if (! $this->check($sheet, $rowNo, [
            [$name !== '', 'name is empty'],
            [mb_strlen($name) <= 100, 'name is longer than 100 characters'],
            [$email === '' || (filter_var($email, FILTER_VALIDATE_EMAIL) && str_ends_with($email, '@'.self::STAFF_EMAIL_DOMAIN)),
                'email should be a NUML staff email (name@'.self::STAFF_EMAIL_DOMAIN.')'],
        ])) {
            return;
        }

        $teacher = Teacher::bestMatch($name, $this->dept->id, lock: true);
        if ($teacher !== null && $teacher->department_id !== null && (int) $teacher->department_id !== $this->dept->id) {
            $this->issue($sheet, $rowNo, "$name is on ".$this->code($teacher->department_id)."'s list; ask an admin to move them");

            return;
        }
        if ($email !== '') {
            $owner = Teacher::where('email', $email)->when($teacher, fn ($q) => $q->whereKeyNot($teacher->id))->first();
            if ($owner !== null) {
                $this->issue($sheet, $rowNo, "$email is already the email of {$owner->name}");

                return;
            }
        }

        $teacher ??= new Teacher(['name' => $name]);
        $teacher->department_id ??= $this->dept->id;
        if ($email !== '') {
            $teacher->email = $email;
        }
        $this->save($teacher);

        // Link the account with that email, if there is one (the same rules as signup).
        if ($teacher->email !== null && $teacher->user_id === null) {
            $user = User::where('email', $teacher->email)->first();
            if ($user !== null && Teacher::linkByEmail($user, $teacher)) {
                $this->counts['linked']++;
            }
        }
    }

    private function courses(string $sheet, int $rowNo, array $r): void
    {
        $code = $r['code'];
        $title = $r['title'];
        $credits = $this->integer($r['credit_hours'] ?? '', 0, 10);
        $lab = $this->yesNo($r['is_lab'] ?? '');
        if (! $this->check($sheet, $rowNo, [
            [$code !== '' && $title !== '', 'code and title are both needed'],
            [mb_strlen($code) <= 20, 'code is longer than 20 characters'],
            [mb_strlen($title) <= 150, 'title is longer than 150 characters'],
            [$credits !== false, 'credit hours should be a whole number from 0 to 10'],
            [$lab !== 'bad', 'lab should be yes or no'],
        ])) {
            return;
        }

        $course = Course::where('department_id', $this->dept->id)->whereRaw('LOWER(code) = ?', [mb_strtolower($code)])
            ->lockForUpdate()->first() ?? new Course(['code' => $code, 'department_id' => $this->dept->id]);
        $course->title = $title;
        if ($credits !== null) {
            $course->credit_hours = $credits;
        }
        if ($lab !== null) {
            $course->is_lab = $lab === 'yes';
        }
        $this->save($course);
    }

    private function sections(string $sheet, int $rowNo, array $r): void
    {
        $name = $r['name'];
        $semester = $this->integer($r['semester'] ?? '', 1, 12);
        $students = $this->integer($r['student_count'] ?? '', 1, 1000);
        if (! $this->check($sheet, $rowNo, [
            [$name !== '', 'section name is empty'],
            [mb_strlen($name) <= 50, 'section name is longer than 50 characters'],
            [$semester !== false, 'semester should be a whole number from 1 to 12'],
            [$students !== false, 'student count should be a whole number from 1 to 1000'],
        ])) {
            return;
        }

        $section = Section::where('department_id', $this->dept->id)->whereRaw('LOWER(name) = ?', [mb_strtolower($name)])
            ->lockForUpdate()->first() ?? new Section(['name' => $name, 'department_id' => $this->dept->id]);
        if ($semester !== null) {
            $section->semester = $semester;
        }
        if ($students !== null) {
            $section->student_count = $students;
        }
        $this->save($section);
    }

    private function rooms(string $sheet, int $rowNo, array $r): void
    {
        $name = $r['name'];
        $capacity = $this->integer($r['capacity'] ?? '', 1, 1000);
        $lab = $this->yesNo($r['room_type'] ?? '');
        $building = $r['building'] ?? '';
        if (! $this->check($sheet, $rowNo, [
            [$name !== '', 'room name is empty'],
            [mb_strlen($name) <= 50, 'room name is longer than 50 characters'],
            [$capacity !== false, 'capacity should be a whole number from 1 to 1000'],
            [$lab !== 'bad', 'type should be lab or lecture'],
            [mb_strlen($building) <= 50, 'building is longer than 50 characters'],
        ])) {
            return;
        }

        $room = Room::whereRaw('LOWER(name) = ?', [mb_strtolower($name)])->orderBy('id')->lockForUpdate()->first();
        if ($room !== null && $room->department_id !== null && $room->department_id !== $this->dept->id) {
            $this->issue($sheet, $rowNo, "$name belongs to ".$this->code($room->department_id));

            return;
        }
        if ($room !== null && $room->department_id === null && Roles::of($this->actor) !== Roles::ADMIN) {
            $this->issue($sheet, $rowNo, "$name is a shared room: only an admin can give it to a department");

            return;
        }

        if ($room !== null && $room->department_id === null) {   // an admin's upload
            $this->notes[] = "$name is a shared room now: saving gives it to {$this->dept->code}, and other departments can no longer book it.";
        }
        $room ??= new Room(['name' => $name]);
        $room->department_id = $this->dept->id;
        if ($capacity !== null) {
            $room->capacity = $capacity;
        }
        if ($lab !== null) {
            $room->room_type = $lab === 'yes' ? 'lab' : 'lecture';
        }
        if ($building !== '') {
            $room->building = $building;
        }
        $this->save($room);
    }

    // ------------------------------------------------------------ helpers

    /** Saves a new or changed row and counts it. */
    private function save(Teacher|Course|Section|Room $model): void
    {
        $key = ! $model->exists ? 'created' : ($model->isDirty() ? 'updated' : 'unchanged');
        $model->save();
        $this->counts[$key]++;
    }

    /** @param  list<array{bool, string}>  $rules  [ok, message]; every failure is reported */
    private function check(string $sheet, int $rowNo, array $rules): bool
    {
        $ok = true;
        foreach ($rules as [$pass, $message]) {
            if (! $pass) {
                $this->issue($sheet, $rowNo, $message);
                $ok = false;
            }
        }

        return $ok;
    }

    private function issue(string $sheet, int $row, string $message): void
    {
        $this->issues[] = new ImportIssue($sheet, $row, $message);
    }

    /** '' -> null (not given), "45" or "45.0" in range -> 45, anything else -> false. */
    private function integer(string $text, int $min, int $max): int|false|null
    {
        if ($text === '') {
            return null;
        }
        if (! preg_match('/^\d+(\.0+)?$/', $text)) {
            return false;
        }
        $n = (int) $text;

        return $n >= $min && $n <= $max ? $n : false;
    }

    /**
     * '' -> null (not given), yes / "Computer Lab" -> yes, no / "Lecture Hall" /
     * "Seminar Room" -> no, anything else -> bad. Whole words only, so
     * "Available" is not a lab (review of #137).
     */
    private function yesNo(string $text): ?string
    {
        $t = mb_strtolower(trim($text));
        if ($t === '') {
            return null;
        }
        if (in_array($t, self::YES, true) || preg_match(self::LAB_WORD, $t)) {
            return 'yes';
        }

        return in_array($t, self::NO, true) || preg_match(self::LECTURE_WORD, $t) ? 'no' : 'bad';
    }

    private function code(int|string $departmentId): string
    {
        return Department::whereKey($departmentId)->value('code') ?? "department $departmentId";
    }

    private function noun(): string
    {
        return ['teachers' => 'teacher', 'courses' => 'course code', 'sections' => 'section', 'rooms' => 'room'][$this->kind];
    }
}
