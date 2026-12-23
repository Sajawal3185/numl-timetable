<?php

namespace App\Services;

use App\Services\TimetableImport\Sheet;
use App\Services\TimetableImport\TimetableParser;
use Throwable;

/**
 * The backend's own check that a file is what the person said it is (PR 5).
 *
 * The page already warns, but a request can skip the page, so the server decides too:
 * a file that clearly belongs to another category is refused (422) before anything is
 * read for saving, in a check (dry_run=true) and in a save (dry_run=false) alike.
 *
 * "Clearly" means: the selected category's columns are missing and another category's
 * are there, or another category's columns fit the file strictly better (a Teachers file
 * has name and email; a Sections list has only name, so name-only files fit several
 * categories and are left alone), or a list is chosen and the file is a timetable (or
 * the reverse). A file that fits no category at all is not refused here: the import reads
 * it and reports the missing header, as before.
 */
final class UploadCategory
{
    public const LISTS = ['teachers', 'courses', 'sections', 'rooms'];

    private const LABELS = [
        'timetable' => 'a timetable',
        'teachers' => 'a teachers list',
        'courses' => 'a courses list',
        'sections' => 'a sections list',
        'rooms' => 'a rooms list',
    ];

    private const NEEDS = [
        'timetable' => 'day, time, course and section columns, or a day and time grid',
        'teachers' => 'a "name" column (and "email" if you have it)',
        'courses' => '"code" and "title" columns',
        'sections' => 'a "section" column',
        'rooms' => 'a "room" column',
    ];

    /**
     * Aborts with 422 and a message for the uploader when the file belongs to another category.
     *
     * @param  list<Sheet>  $sheets
     * @param  bool|null  $isTimetable  when the caller has parsed the file as a timetable already: did it find classes?
     */
    public static function assertMatches(string $kind, array $sheets, string $departmentCode, ?bool $isTimetable = null): void
    {
        // Classes were read, or the sheet has a timetable's own header (day, time, course): a timetable
        // whose rows are all wrong is still a timetable, and its rows are reported, not refused here.
        $isTimetable = ($isTimetable ?? self::looksLikeTimetable($sheets, $departmentCode)) || self::hasTimetableHeader($sheets);

        if ($kind === 'timetable') {
            if ($isTimetable) {
                return;
            }
            $fits = self::bestLists($sheets, self::LISTS);
            if ($fits !== []) {
                self::refuse($kind, $fits);
            }

            return;   // nothing recognised: the import reports what it could not read
        }

        if ($isTimetable) {
            self::refuse($kind, ['timetable']);
        }

        $scores = [];
        foreach (self::LISTS as $list) {
            $scores[$list] = DepartmentImport::headerScore($list, $sheets);
        }
        $own = $scores[$kind] ?? 0;
        $better = array_keys(array_filter($scores, fn (int $score, string $list) => $list !== $kind && $score > $own, ARRAY_FILTER_USE_BOTH));
        if ($better !== []) {
            // only the best fitting ones: a name-only file must not be called every list at once
            $top = max(array_map(fn (string $list) => $scores[$list], $better));
            self::refuse($kind, array_values(array_filter($better, fn (string $list) => $scores[$list] === $top)));
        }
    }

    /** @param list<Sheet> $sheets */
    private static function hasTimetableHeader(array $sheets): bool
    {
        foreach ($sheets as $sheet) {
            if (TimetableParser::findFlatHeader($sheet->cells) !== null) {
                return true;
            }
        }

        return false;
    }

    /** @param list<Sheet> $sheets */
    private static function looksLikeTimetable(array $sheets, string $departmentCode): bool
    {
        try {
            return TimetableParser::parse($sheets, $departmentCode)->rows !== [];
        } catch (Throwable) {
            return false;   // not a timetable, as far as we can tell: the selected import reads it
        }
    }

    /**
     * The lists that fit the file best (and at all).
     *
     * @param  list<Sheet>  $sheets
     * @param  list<string>  $lists
     * @return list<string>
     */
    private static function bestLists(array $sheets, array $lists): array
    {
        $scores = [];
        foreach ($lists as $list) {
            $scores[$list] = DepartmentImport::headerScore($list, $sheets);
        }
        $top = max($scores);

        return $top === 0 ? [] : array_values(array_keys(array_filter($scores, fn (int $s) => $s === $top)));
    }

    /** @param list<string> $actual the categories the file looks like */
    private static function refuse(string $selected, array $actual): never
    {
        $names = array_map(fn (string $k) => self::LABELS[$k], $actual);
        $looks = count($names) === 1 ? $names[0] : implode(', ', array_slice($names, 0, -1)).' or '.end($names);

        abort(422, 'This file looks like '.$looks.', not '.self::LABELS[$selected].'. '
            .ucfirst(self::LABELS[$selected]).' needs '.self::NEEDS[$selected]
            .'. Choose the matching category, or upload the right file.');
    }
}
