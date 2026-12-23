<?php
namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreTeacherExemptionRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            'timetable_entry_id' => [
                'required',
                'integer',
                'exists:timetable_entries,id',
            ],
            'class_date' => [
                'required',
                'date_format:Y-m-d',
                'after_or_equal:today',
            ],
            'reason' => [
                'required',
                'string',
                'min:5',
                'max:2000',
            ],
        ];
    }
}
