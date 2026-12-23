<?php
namespace App\Http\Resources;

use App\Models\TeacherExemptionRequest;
use App\Support\Fmt;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * @mixin TeacherExemptionRequest
 */
class TeacherExemptionRequestResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'teacher_id' => $this->teacher_id,
            'teacher' => $this->teacher?->name,
            'timetable_entry_id' => $this->timetable_entry_id,
            'class_date' => Fmt::date($this->class_date),
            'reason' => $this->reason,
            'status' => $this->status,
            'decision_by' => $this->decision_by,
            'decision_note' => $this->decision_note,
            'decided_at' => Fmt::dateTime($this->decided_at),
            'created_at' => Fmt::dateTime($this->created_at),
        ];
    }
}
