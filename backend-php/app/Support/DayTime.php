<?php

namespace App\Support;

/**
 * normalize_day and parse_time from backend/app/services/timetable_import.py,
 * used by the query filters (?day=mon, ?start=9:00). Times come back as
 * "HH:MM:SS", the form the TIME columns hold, so they compare as strings.
 */
final class DayTime
{
    /** NUML's own clock, for "today" (the app itself runs in UTC). */
    public const LOCAL_TIMEZONE = 'Asia/Karachi';

    public const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    /**
     * The days classes may be on: Monday to Friday (13 Dec: no Sunday classes;
     * 23 Dec: no Saturday classes either, the campus is closed). DAYS keeps the
     * weekend so "Sat" and "Sun" are still read as days, and such a row can be
     * refused by name rather than misread.
     */
    public const CLASS_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

    public const NO_CLASSES_ON = 'There are no classes on Saturday or Sunday';

    /**
     * The hours the university works: the morning shift from 08:00, the afternoon
     * shift until 19:10. A class added or changed by hand must fit inside them.
     * The frontend has the same hours in tt-config.js (WORKING_HOURS): keep both in step.
     */
    public const WORKING_START = '08:00:00';

    public const WORKING_END = '19:10:00';

    public const OUTSIDE_HOURS = 'Classes are between 08:00 and 19:10, the hours the university works.';

    private const TIME_RE = '/(?<!\d)(\d{1,2})\s*[:.]\s*(\d{2})\s*([ap]\.?m\.?)?|(?<!\d)(\d{1,2})\s*([ap]\.?m\.?)/i';

    /** "mon", "MONDAY", "Mon." -> "Monday"; null if it isn't a day. */
    public static function normalizeDay(?string $text): ?string
    {
        $letters = preg_replace('/[^a-z]/', '', strtolower($text ?? ''));
        $prefix = substr($letters, 0, 3);

        foreach (self::DAYS as $day) {
            if (strlen($prefix) === 3 && strtolower(substr($day, 0, 3)) === $prefix) {
                return $day;
            }
        }

        return null;
    }

    /** "8:30", "08.30", "8:30 AM", "2 pm" -> "HH:MM:00"; null if it isn't a time. */
    public static function parseTime(?string $text): ?string
    {
        if (! preg_match(self::TIME_RE, $text ?? '', $m, PREG_UNMATCHED_AS_NULL)) {
            return null;
        }

        return $m[1] !== null
            ? self::toTime((int) $m[1], (int) $m[2], $m[3])
            : self::toTime((int) $m[4], 0, $m[5]);
    }

    /**
     * "08:30 - 10:00", "8:30 to 10", "1:00-2:30 PM" -> ["08:30:00", "10:00:00"]; null if
     * it isn't a range. (Like Python, "PM" on the end only changes the end time.)
     *
     * @return array{0: string, 1: string}|null
     */
    public static function parseTimeRange(?string $text): ?array
    {
        $text = trim($text ?? '');
        if ($text === '') {
            return null;
        }
        $parts = preg_split('/\s*(?:-|\x{2013}|\x{2014}|\bto\b)\s*/iu', $text, 2);
        if (count($parts) !== 2) {
            return null;
        }
        $start = self::parseTime($parts[0]);
        $end = self::parseTime($parts[1]);

        return $start === null || $end === null ? null : [$start, $end];
    }

    private static function toTime(int $hour, int $minute, ?string $meridiem): ?string
    {
        $meridiem = str_replace('.', '', strtolower($meridiem ?? ''));
        if ($meridiem === 'pm' && $hour < 12) {
            $hour += 12;
        } elseif ($meridiem === 'am' && $hour === 12) {
            $hour = 0;
        } elseif ($meridiem === '' && $hour >= 1 && $hour <= 7) {
            $hour += 12;   // no am/pm: classes run about 08:00-19:00, so 1-7 is the afternoon
        }

        if ($hour > 23 || $minute > 59) {
            return null;
        }

        return sprintf('%02d:%02d:00', $hour, $minute);
    }

    /** Python's repr() of a string, for messages like "Unrecognised day: 'Funday'". */
    public static function repr(string $text): string
    {
        return str_contains($text, "'") && ! str_contains($text, '"') ? '"'.$text.'"' : "'".$text."'";
    }
}
