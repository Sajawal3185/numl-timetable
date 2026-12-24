<?php

namespace App\Http\Requests;

use App\Services\ClassChange;
use Illuminate\Foundation\Http\FormRequest;

/** The class to move and the day and time that suit the teacher. The hours are checked in ClassChange::normalize(). */
class StoreTeacherExemptionRequest extends FormRequest
{
    public function rules(): array
    {
        // The same shapes as a class added by hand, so "9:00" and "09:00:00" both work.
        $class = ClassChange::rules(required: true);

        return [
            'timetable_entry_id' => ['required', 'integer', 'exists:timetable_entries,id'],
            'suggested_day' => $class['day_of_week'],
            'suggested_start' => $class['start_time'],
            'suggested_end' => $class['end_time'],
            'reason' => ['required', 'string', 'min:5', 'max:2000'],
        ];
    }
}
