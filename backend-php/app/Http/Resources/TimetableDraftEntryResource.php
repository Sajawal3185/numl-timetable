<?php

namespace App\Http\Resources;

use App\Support\Fmt;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** One class of a draft: TimetableEntryResource's fields, plus where it came from. */
class TimetableDraftEntryResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'draft_id' => $this->draft_id,
            'source_entry_id' => $this->source_entry_id,
            'source' => $this->source,
            'term' => $this->term,
            'section_id' => $this->section_id,
            'course_id' => $this->course_id,
            'teacher_id' => $this->teacher_id,
            'room_id' => $this->room_id,
            'day_of_week' => $this->day_of_week,
            'start_time' => Fmt::time($this->start_time),
            'end_time' => Fmt::time($this->end_time),
            'group_label' => (string) $this->group_label,
            'elective_group' => $this->elective_group,
        ];
    }
}
