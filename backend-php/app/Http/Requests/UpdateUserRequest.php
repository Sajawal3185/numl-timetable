<?php

namespace App\Http\Requests;

use App\Rules\MaxBytes;
use App\Rules\NoNulByte;
use App\Rules\NotBlankInteger;
use App\Rules\PersonName;
use Illuminate\Foundation\Http\FormRequest;

/**
 * PUT /api/admin/users/{id} body: any of {name, role, teacher_id, department_id, section_id, password, roll_number}.
 * Only the fields sent change; teacher_id or department_id null clears them.
 * Which changes are allowed is checked in the controller (400/409 with a message).
 */
class UpdateUserRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            // a corrected name (someone signed up as "-1"); same rule as signup
            'name' => ['sometimes', 'required', 'string', 'max:100', new PersonName],
            'role' => ['sometimes', 'required', 'string'],
            'teacher_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
            'department_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
            // a student's section (their department follows it), or null to clear it
            'section_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
            // a new password for someone who can't use forgot-password (no email on the account)
            'password' => ['sometimes', 'required', 'string', 'min:8', new MaxBytes, new NoNulByte],
            // a student's roll number, or null to free it (checked in the controller)
            'roll_number' => ['sometimes', 'nullable', 'string', 'max:20'],
        ];
    }
}
