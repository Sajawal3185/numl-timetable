<?php
namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class DecideTeacherExemptionRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            'decision_note' => [
                'nullable',
                'string',
                'max:2000',
            ],
        ];
    }

    public function note(): ?string
    {
        $note = $this->validated('decision_note');

        return $note === null ? null : trim($note);
    }
}
