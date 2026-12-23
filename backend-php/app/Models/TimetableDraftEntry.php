<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** One class of a timetable draft; the same fields as TimetableEntry. */
class TimetableDraftEntry extends Model
{
    public $timestamps = false;

    /** The fields a class has, live or in a draft; published as they are. */
    public const CLASS_FIELDS = ['term', 'section_id', 'course_id', 'teacher_id', 'room_id', 'day_of_week', 'start_time', 'end_time',
        'group_label', 'elective_group'];

    protected $fillable = ['draft_id', 'source_entry_id', 'source', ...self::CLASS_FIELDS];

    protected function casts(): array
    {
        return [
            'draft_id' => 'integer',
            'source_entry_id' => 'integer',
            'section_id' => 'integer',
            'course_id' => 'integer',
            'teacher_id' => 'integer',
            'room_id' => 'integer',
        ];
    }

    public function draft(): BelongsTo
    {
        return $this->belongsTo(TimetableDraft::class, 'draft_id');
    }
}
