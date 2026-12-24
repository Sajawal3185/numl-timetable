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
        $entry = $this->timetableEntry;
        // While it waits, "from" is where the class is now (it may have moved since the
        // request was sent). Once decided, it is where the class was at that moment.
        $live = $this->status === 'pending' && $entry !== null;

        return [
            'id' => $this->id,
            'teacher_id' => $this->teacher_id,
            'teacher' => $this->teacher?->name,
            'timetable_entry_id' => $this->timetable_entry_id,
            'course_code' => $entry?->course?->code,     // null once the class is deleted
            'section' => $entry?->section?->name,
            'room' => $entry?->room?->name,
            'from_day' => $live ? $entry->day_of_week : $this->from_day,
            'from_start' => Fmt::time($live ? $entry->start_time : $this->from_start),
            'from_end' => Fmt::time($live ? $entry->end_time : $this->from_end),
            'suggested_day' => $this->suggested_day,
            'suggested_start' => Fmt::time($this->suggested_start),
            'suggested_end' => Fmt::time($this->suggested_end),
            'class_date' => Fmt::date($this->class_date),   // the old one-date form only
            'reason' => $this->reason,
            'status' => $this->status,
            'decision_by' => $this->decision_by,
            'decision_note' => $this->decision_note,
            'decided_at' => Fmt::dateTime($this->decided_at),
            'created_at' => Fmt::dateTime($this->created_at),
            'review' => $this->resource->review,   // for whoever may decide it; null for everyone else
        ];
    }
}
