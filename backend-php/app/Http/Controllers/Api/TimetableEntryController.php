<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\TimetableEntryResource;
use App\Models\Course;
use App\Models\Room;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Rules\NotBlankInteger;
use App\Services\MakeupSolver;
use App\Services\Notifier;
use App\Services\SchedulerRules;
use App\Support\DayTime;
use App\Support\Fmt;
use App\Support\Roles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class TimetableEntryController extends Controller
{
    private const FIELDS = [
        'section_id',
        'course_id',
        'teacher_id',
        'room_id',
        'day_of_week',
        'start_time',
        'end_time',
        'group_label',
    ];

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate($this->rules(required: true));

        $entry = $this->save($request, new TimetableEntry, $data);

        return (new TimetableEntryResource($entry))
            ->response()
            ->setStatusCode(201);
    }

    public function update(Request $request, int $entryId): TimetableEntryResource
    {
        $data = $request->validate($this->rules(required: false));

        $entry = TimetableEntry::find($entryId)
            ?? abort(404, 'Class not found');

        return new TimetableEntryResource(
            $this->save($request, $entry, $data)
        );
    }

    public function destroy(Request $request, int $entryId): Response
    {
        DB::transaction(function () use ($request, $entryId) {
            $entry = TimetableEntry::whereKey($entryId)
                ->lockForUpdate()
                ->first() ?? abort(404, 'Class not found');

            $this->authorizeSection($request, $entry->section_id);

            $what = $this->describe($entry);

            $swaps = SwapRequest::where('entry_id', $entry->id)
                ->orWhere('target_entry_id', $entry->id)
                ->delete();

            $entry->delete();

            Notifier::notifyMany(
                Notifier::recipientsForEntries(
                    [$entry->teacher_id],
                    [$entry->section_id]
                ),
                'schedule_changed',
                "Class removed from the timetable: $what."
            );

            Log::info('Timetable class removed', [
                'entry_id' => $entryId,
                'swaps_removed' => $swaps,
                'by' => $request->user()->id,
            ]);
        });

        return response()->noContent();
    }

    private function rules(bool $required): array
    {
        $need = $required ? 'required' : 'sometimes';

        $time = [
            $need,
            'string',
            'regex:/^\d{1,2}:\d{2}(:\d{2})?$/',
        ];

        return [
            'section_id' => [$need, new NotBlankInteger, 'integer'],
            'course_id' => [$need, new NotBlankInteger, 'integer'],
            'teacher_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
            'room_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
            'day_of_week' => [$need, 'string', 'max:10'],
            'start_time' => $time,
            'end_time' => $time,
            'group_label' => ['sometimes', 'nullable', 'string', 'max:20'],
        ];
    }

    private function save(
        Request $request,
        TimetableEntry $entry,
        array $data
    ): TimetableEntry {
        try {
            return DB::transaction(function () use ($request, $entry, $data) {
                $isNew = ! $entry->exists;

                if (! $isNew) {
                    $entry = TimetableEntry::whereKey($entry->id)
                        ->lockForUpdate()
                        ->first() ?? abort(404, 'Class not found');

                    $this->authorizeSection($request, $entry->section_id);
                }

                $before = $isNew ? null : $entry->replicate();
                $wasWhat = $isNew ? null : $this->describe($entry);

                $fields = [
                    ...($isNew ? [] : $entry->only(self::FIELDS)),
                    ...$data,
                ];

                $section = Section::find($fields['section_id'])
                    ?? abort(422, 'Section not found');

                $this->authorizeSection($request, $section->id);

                Course::whereKey($fields['course_id'])->exists()
                    || abort(422, 'Course not found');

                if (($fields['teacher_id'] ?? null) !== null) {
                    Teacher::whereKey($fields['teacher_id'])->exists()
                        || abort(422, 'Teacher not found');
                }

                if (($fields['room_id'] ?? null) !== null) {
                    Room::whereKey($fields['room_id'])->exists()
                        || abort(422, 'Room not found');
                }

                $day = DayTime::normalizeDay($fields['day_of_week'])
                    ?? abort(
                        422,
                        'Unrecognised day: '.DayTime::repr(
                            (string) $fields['day_of_week']
                        )
                    );

                in_array($day, DayTime::CLASS_DAYS, true)
                    || abort(422, DayTime::NO_CLASSES_ON);

                $start = Fmt::time((string) $fields['start_time']);
                $end = Fmt::time((string) $fields['end_time']);

                if (
                    $start >= '24:00:00'
                    || $end >= '24:00:00'
                    || $end <= $start
                ) {
                    abort(
                        422,
                        'The end time must be after the start time, both within the day.'
                    );
                }

                $entry->fill([
                    'section_id' => (int) $fields['section_id'],
                    'course_id' => (int) $fields['course_id'],
                    'teacher_id' => isset($fields['teacher_id'])
                        ? (int) $fields['teacher_id']
                        : null,
                    'room_id' => isset($fields['room_id'])
                        ? (int) $fields['room_id']
                        : null,
                    'day_of_week' => $day,
                    'start_time' => $start,
                    'end_time' => $end,
                    'group_label' => (string) ($fields['group_label'] ?? ''),
                ]);

                $candidate = [
                    'day' => $day,
                    'start' => $start,
                    'end' => $end,
                    'section_id' => $entry->section_id,
                    'course_id' => $entry->course_id,
                    'teacher_id' => $entry->teacher_id,
                    'room_id' => $entry->room_id,
                    'elective_group' => $entry->elective_group,
                    'group_label' => $entry->group_label,
                    'entry_id' => $isNew ? null : $entry->id,
                    'entry_type' => 'timetable',
                ];

                foreach (
                    app(MakeupSolver::class)->activeSlots(
                        $entry->term ?? 'Fall 2026'
                    ) as $slot
                ) {
                    if ($clash = SchedulerRules::hardClashes(
                        $candidate,
                        [$slot]
                    )) {
                        abort(
                            409,
                            $this->clashMessage(
                                $clash[0]['kind'],
                                $slot,
                                $candidate
                            )
                        );
                    }
                }

                $entry->save();

                $teachers = [$entry->teacher_id, $before?->teacher_id];
                $sections = [$entry->section_id, $before?->section_id];

                $now = $this->describe($entry);

                Notifier::notifyMany(
                    Notifier::recipientsForEntries($teachers, $sections),
                    'schedule_changed',
                    $isNew
                        ? "Class added to the timetable: $now."
                        : "Timetable changed: $now (was $wasWhat).",
                    $entry->id
                );

                Log::info(
                    $isNew
                        ? 'Timetable class added'
                        : 'Timetable class changed',
                    [
                        'entry_id' => $entry->id,
                        'by' => $request->user()->id,
                    ]
                );

                return $entry;
            });
        } catch (UniqueConstraintViolationException) {
            abort(409, 'This section already has this course at that time.');
        }
    }

    private function authorizeSection(Request $request, int $sectionId): void
    {
        $departmentId = Section::whereKey($sectionId)
            ->value('department_id');

        // Only Coordinator (own department) and Admin can edit.
        if (! Roles::canOperateDepartment($request->user(), $departmentId)) {
            abort(
                403,
                "You can only change your own department's timetable"
            );
        }
    }

    private function describe(TimetableEntry $e): string
    {
        $course = Course::whereKey($e->course_id)->value('code')
            ?? "course #{$e->course_id}";

        $section = Section::whereKey($e->section_id)->value('name')
            ?? "section #{$e->section_id}";

        $room = $e->room_id
            ? Room::whereKey($e->room_id)->value('name')
            : null;

        return "$course for $section on {$e->day_of_week} "
            .substr(Fmt::time($e->start_time), 0, 5)
            .'-'
            .substr(Fmt::time($e->end_time), 0, 5)
            .($room ? " in $room" : '');
    }

    private function clashMessage(
        string $kind,
        array $slot,
        array $candidate
    ): string {
        $what = (
            Course::whereKey($slot['course_id'])->value('code')
            ?? 'a class'
        )
            .' for '
            .(
                Section::whereKey($slot['section_id'])->value('name')
                ?? 'a section'
            )
            .($slot['entry_type'] === 'makeup' ? ' (a makeup class)' : '');

        $when = "{$slot['day']} "
            .substr($slot['start'], 0, 5)
            .'-'
            .substr($slot['end'], 0, 5);

        return match ($kind) {
            'teacher_clash' => (
                Teacher::whereKey($candidate['teacher_id'])->value('name')
                ?? 'The teacher'
            )." already teaches $what on $when.",

            'room_clash' => (
                Room::whereKey($candidate['room_id'])->value('name')
                ?? 'The room'
            )." is already used by $what on $when.",

            default => (
                Section::whereKey($candidate['section_id'])->value('name')
                ?? 'The section'
            )." already has $what on $when.",
        };
    }
}
