<?php

namespace App\Services;

use App\Models\Course;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Rules\NotBlankInteger;
use App\Support\DayTime;
use App\Support\Fmt;

/**
 * One class added or changed by hand: live (TimetableEntryController, an
 * admin) or in a department's draft (TimetableDraftController, the
 * coordinator). Both take the same input and refuse the same things.
 */
final class ClassChange
{
    public const FIELDS = ['section_id', 'course_id', 'teacher_id', 'room_id', 'day_of_week', 'start_time', 'end_time', 'group_label'];

    public static function rules(bool $required): array
    {
        $need = $required ? 'required' : 'sometimes';
        $time = [$need, 'string', 'regex:/^\d{1,2}:\d{2}(:\d{2})?$/'];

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

    /**
     * The class's fields once checked: the class's own (none for a new one)
     * with the request's on top. 422 for a missing section, course, teacher or
     * room, a day with no classes, or an end not after the start.
     */
    public static function normalize(array $fields): array
    {
        Section::whereKey($fields['section_id'])->exists() || abort(422, 'Section not found');
        Course::whereKey($fields['course_id'])->exists() || abort(422, 'Course not found');
        if (($fields['teacher_id'] ?? null) !== null) {
            Teacher::whereKey($fields['teacher_id'])->exists() || abort(422, 'Teacher not found');
        }
        if (($fields['room_id'] ?? null) !== null) {
            Room::whereKey($fields['room_id'])->exists() || abort(422, 'Room not found');
        }
        $day = DayTime::normalizeDay($fields['day_of_week']) ?? abort(422, 'Unrecognised day: '.DayTime::repr((string) $fields['day_of_week']));
        in_array($day, DayTime::CLASS_DAYS, true) || abort(422, DayTime::NO_CLASSES_ON);
        $start = Fmt::time((string) $fields['start_time']);
        $end = Fmt::time((string) $fields['end_time']);
        if ($start >= '24:00:00' || $end >= '24:00:00' || $end <= $start) {
            abort(422, 'The end time must be after the start time, both within the day.');
        }
        if ($start < DayTime::WORKING_START || $end > DayTime::WORKING_END) {   // #10: 08:00 to 19:10
            abort(422, DayTime::OUTSIDE_HOURS);
        }

        return [
            'section_id' => (int) $fields['section_id'], 'course_id' => (int) $fields['course_id'],
            'teacher_id' => isset($fields['teacher_id']) ? (int) $fields['teacher_id'] : null,
            'room_id' => isset($fields['room_id']) ? (int) $fields['room_id'] : null,
            'day_of_week' => $day, 'start_time' => $start, 'end_time' => $end,
            'group_label' => (string) ($fields['group_label'] ?? ''),
        ];
    }

    /** A class (live or draft) as a SchedulerRules slot. */
    public static function slot(object|array $c, ?int $entryId, string $entryType = 'timetable'): array
    {
        $c = (object) $c;

        return ['day' => $c->day_of_week, 'start' => Fmt::time((string) $c->start_time), 'end' => Fmt::time((string) $c->end_time),
            'section_id' => (int) $c->section_id, 'course_id' => (int) $c->course_id,
            'teacher_id' => $c->teacher_id !== null ? (int) $c->teacher_id : null, 'room_id' => $c->room_id !== null ? (int) $c->room_id : null,
            'elective_group' => $c->elective_group ?? null, 'group_label' => (string) ($c->group_label ?? ''),
            'entry_id' => $entryId, 'entry_type' => $entryType];
    }

    /** The first class in the way, named for the coordinator; null when none. */
    public static function firstClash(array $candidate, iterable $slots): ?string
    {
        // One slot at a time, so the message can name the class in the way.
        foreach ($slots as $slot) {
            if ($clash = SchedulerRules::hardClashes($candidate, [$slot])) {
                return self::clashMessage($clash[0]['kind'], $slot, $candidate);
            }
        }

        return null;
    }

    /** "SE-311 for BSSE-5A on Monday 08:00-08:50 in R-101" */
    public static function describe(object $e): string
    {
        $course = Course::whereKey($e->course_id)->value('code') ?? "course #{$e->course_id}";
        $section = Section::whereKey($e->section_id)->value('name') ?? "section #{$e->section_id}";
        $room = $e->room_id ? Room::whereKey($e->room_id)->value('name') : null;

        return "$course for $section on {$e->day_of_week} ".substr(Fmt::time($e->start_time), 0, 5).'-'.substr(Fmt::time($e->end_time), 0, 5)
            .($room ? " in $room" : '');
    }

    /** SchedulerRules speaks in ids ("Teacher #4 ..."); the coordinator gets names and the class in the way. */
    private static function clashMessage(string $kind, array $slot, array $candidate): string
    {
        $what = (Course::whereKey($slot['course_id'])->value('code') ?? 'a class').' for '
            .(Section::whereKey($slot['section_id'])->value('name') ?? 'a section')
            .($slot['entry_type'] === 'makeup' ? ' (a makeup class)' : '');
        $when = "{$slot['day']} ".substr($slot['start'], 0, 5).'-'.substr($slot['end'], 0, 5);

        return match ($kind) {
            'teacher_clash' => (Teacher::whereKey($candidate['teacher_id'])->value('name') ?? 'The teacher')." already teaches $what on $when.",
            'room_clash' => (Room::whereKey($candidate['room_id'])->value('name') ?? 'The room')." is already used by $what on $when.",
            default => (Section::whereKey($candidate['section_id'])->value('name') ?? 'The section')." already has $what on $when.",
        };
    }
}
