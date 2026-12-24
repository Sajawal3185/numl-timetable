<?php

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

/** Accept: an optional note, and another room when the class's own is taken. Reject: the note is required. */
class DecideTeacherExemptionRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            'decision_note' => ['nullable', 'string', 'max:2000'],
            'room_id' => ['nullable', 'integer'],
        ];
    }

    public function note(): ?string
    {
        $note = trim((string) $this->validated('decision_note'));

        return $note === '' ? null : $note;
    }

    public function requiredNote(): string
    {
        return $this->note() ?? abort(422, 'Write a note explaining the rejection');
    }

    public function roomId(): ?int
    {
        $id = $this->validated('room_id');

        return $id === null ? null : (int) $id;
    }
}
