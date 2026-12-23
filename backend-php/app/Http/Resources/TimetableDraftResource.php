<?php

namespace App\Http\Resources;

use App\Support\Fmt;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** A timetable draft (TimetableDraftController). */
class TimetableDraftResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'department_id' => $this->department_id,
            'department_code' => $this->department?->code,
            'status' => $this->status,
            'replaces' => (bool) $this->replaces,
            'entry_count' => $this->entries_count ?? $this->entries()->count(),
            'created_by' => $this->created_by,
            'created_at' => Fmt::dateTime($this->created_at),
            'submitted_by' => $this->submitted_by,
            'submitted_by_name' => $this->submitter?->name,
            'submitted_at' => Fmt::dateTime($this->submitted_at),
            'decided_by' => $this->decided_by,
            'decided_by_name' => $this->decider?->name,
            'decided_at' => Fmt::dateTime($this->decided_at),
            'decision_note' => $this->decision_note,
        ];
    }
}
