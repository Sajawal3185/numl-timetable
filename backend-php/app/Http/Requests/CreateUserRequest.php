<?php

namespace App\Http\Requests;

use App\Rules\NotBlankInteger;
use App\Rules\PersonName;
use App\Services\Security;
use Illuminate\Foundation\Http\FormRequest;

/**
 * POST /api/auth/users body (CreateUserRequest in auth.py).
 * Which roles are allowed, and the HOD/department rules, are checked in the
 * controller, because Python answers those with 400, not 422.
 */
class CreateUserRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            // Column sizes (users.name VARCHAR(100), users.identifier VARCHAR(150)):
            // strict MySQL refuses longer values with a 500. Python has no cap.
            'name' => ['required', 'string', 'max:100', new PersonName],
            'identifier' => ['required', 'string', 'max:150'],
            // 12+ for a new admin, 8+ for anyone else (Security::minPassword).
            'password' => Security::passwordRules(is_string($this->input('role')) ? $this->input('role') : null),
            'role' => ['required', 'string'],
            'department_id' => ['nullable', new NotBlankInteger, 'integer'],
        ];
    }
}
