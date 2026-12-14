<?php

namespace App\Rules;

use Closure;
use Illuminate\Contracts\Validation\ValidationRule;

/**
 * A person's name: at least two letters, and only letters, spaces and the
 * marks names use (. ' -). A teacher signed up as "-1": the coordinator then
 * saw "-1" in the staff list and couldn't tell who it was. Letters are any
 * script's (\p{L}, with \p{M} for Urdu and accented letters), so "Ayesha
 * Arooj", "Dr. Safi Ullah Nasir", "O'Neil" and "عائشہ" all pass.
 * Run after 'string' and 'max'; the value is checked trimmed, as it is saved.
 */
class PersonName implements ValidationRule
{
    public const MESSAGE = 'Enter your full name: at least two letters, no numbers.';

    public const PATTERN = "/^[\\p{L}\\p{M}][\\p{L}\\p{M} .'\\-]*$/u";

    public function validate(string $attribute, mixed $value, Closure $fail): void
    {
        if (! is_string($value)) {
            return;   // 'string' already failed
        }
        $name = trim($value);
        if (! preg_match(self::PATTERN, $name) || preg_match_all('/\p{L}/u', $name) < 2) {
            $fail(self::MESSAGE);
        }
    }
}
