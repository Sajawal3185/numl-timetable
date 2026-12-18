<?php

namespace App\Services;

use App\Services\TimetableImport\Sheet;
use App\Services\TimetableImport\TimetableParser;
use App\Support\DayTime;

/** Identifies upload categories from workbook contents, never from the filename. */
final class UploadCategoryDetector
{
    /** @param list<Sheet> $sheets */
    private static function looksLikeTimetable(array $sheets): bool
    {
        $aliases = [
            'day' => ['day', 'days', 'weekday'],
            'time' => ['time', 'timing', 'timings', 'slot', 'time slot', 'period', 'lecture time'],
            'start' => ['start', 'start time', 'from', 'begin'],
            'end' => ['end', 'end time', 'to', 'until'],
            'course' => ['course', 'course title', 'course name', 'subject', 'subject name', 'title', 'course code', 'code'],
        ];
        foreach ($sheets as $sheet) {
            foreach (array_slice($sheet->cells, 0, 20) as $row) {
                $values = array_map(static fn ($v) => mb_strtolower(trim((string) $v)), $row);
                $has = static fn (array $names): bool => count(array_intersect($values, $names)) > 0;
                $hasTime = $has($aliases['time']) || ($has($aliases['start']) && $has($aliases['end']));
                if ($has($aliases['day']) && $hasTime && $has($aliases['course'])) {
                    return true;
                }
            }

            // Grid timetable: at least two time-range cells and a weekday in a leading column.
            $candidate = $sheet->cells;
            for ($attempt = 0; $attempt < 2; $attempt++) {
                foreach (array_slice($candidate, 0, 15) as $r => $row) {
                    $slots = [];
                    foreach ($row as $c => $cell) {
                        if (DayTime::parseTimeRange((string) $cell) !== null) $slots[] = $c;
                    }
                    if (count($slots) >= 2) {
                        $width = max(array_map('count', $candidate) ?: [0]);
                        for ($c = 0; $c < min(4, $width); $c++) {
                            for ($rr = $r + 1; $rr < count($candidate); $rr++) {
                                if (DayTime::normalizeDay((string) ($candidate[$rr][$c] ?? '')) !== null) return true;
                            }
                        }
                    }
                }
                $width = max(array_map('count', $candidate) ?: [0]);
                $candidate = $width ? array_map(static function ($c) use ($candidate) {
                    return array_map(static fn ($row) => $row[$c] ?? '', $candidate);
                }, range(0, $width - 1)) : [];
            }
        }
        return false;
    }

    /** @param list<Sheet> $sheets */
    public static function detect(array $sheets): ?string
    {
        if (self::looksLikeTimetable($sheets)) {
            return 'timetable';
        }

        $scores = ['teachers' => 0, 'courses' => 0, 'sections' => 0, 'rooms' => 0];
        foreach ($sheets as $sheet) {
            foreach (array_slice($sheet->cells, 0, 10) as $row) {
                $values = array_map(static fn ($v) => mb_strtolower(trim((string) $v)), $row);
                $has = static fn (array $names): bool => count(array_intersect($values, $names)) > 0;

                // Use distinctive combinations; a generic "Name" column alone is ambiguous.
                if ($has(['email', 'e-mail', 'email address', 'numl email', 'official email'])
                    && $has(['name', 'teacher', 'teacher name', 'instructor', 'instructor name', 'faculty', 'faculty member'])) {
                    $scores['teachers'] = max($scores['teachers'], 5);
                }
                if ($has(['code', 'course code', 'course no', 'course number', 'course id'])
                    && $has(['title', 'course title', 'course name', 'name', 'course'])) {
                    $scores['courses'] = max($scores['courses'], 5);
                }
                if ($has(['section', 'section name', 'class', 'batch'])
                    && $has(['semester', 'sem', 'students', 'student count', 'no of students', 'number of students', 'strength', 'enrolled', 'size'])) {
                    $scores['sections'] = max($scores['sections'], 5);
                }
                if ($has(['room', 'room name', 'room no', 'room number'])
                    && $has(['capacity', 'seats', 'size', 'type', 'room type', 'lab', 'building', 'block'])) {
                    $scores['rooms'] = max($scores['rooms'], 5);
                }
            }
        }

        $best = max($scores);
        if ($best === 0 || count(array_filter($scores, static fn ($score) => $score === $best)) !== 1) {
            return null;
        }

        return array_search($best, $scores, true) ?: null;
    }
}
