<?php

namespace App\Http\Requests;

use App\Support\Limits;
use App\Rules\NotBlankInteger;
use Illuminate\Foundation\Http\FormRequest;

/** POST /api/rooms body (RoomIn in schemas/portal.py). */
class StoreRoomRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            'name' => ['required', 'string', 'min:1', 'max:50'],
            'capacity' => ['required', new NotBlankInteger, 'integer', 'min:1', 'max:'.Limits::MAX_SEATS],
            'building' => ['nullable', 'string', 'max:50'],
            'room_type' => ['sometimes', 'string', 'in:lecture,lab'],
            // the owning department; left out = the HOD's or coordinator's own, or shared (null) for an admin
            'department_id' => ['sometimes', 'nullable', new NotBlankInteger, 'integer'],
        ];
    }
}
