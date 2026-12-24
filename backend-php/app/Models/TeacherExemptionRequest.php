<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A teacher's request to move one of their weekly classes to another day and
 * time, for good. (It began as a one-date exemption, hence the name; see
 * 2026_12_24_000001.) Rows with a class_date and no suggested_day are from
 * that old form: history only, they can't move a class.
 */
class TeacherExemptionRequest extends Model
{
    /**
     * What the person deciding needs to know right now: the class in the way,
     * the free rooms, an open draft (TeacherExemptionService::review()). Worked
     * out on every read, never saved, so it is a plain property, not a column.
     */
    public ?array $review = null;

    protected $fillable = [
        'teacher_id',
        'timetable_entry_id',
        'class_date',
        'suggested_day',
        'suggested_start',
        'suggested_end',
        'from_day',
        'from_start',
        'from_end',
        'reason',
        'status',
        'decision_by',
        'decision_note',
        'decided_at',
    ];

    protected $casts = [
        'class_date' => 'date',
        'decided_at' => 'datetime',
    ];

    public function teacher(): BelongsTo
    {
        return $this->belongsTo(Teacher::class);
    }

    public function timetableEntry(): BelongsTo
    {
        return $this->belongsTo(TimetableEntry::class);
    }

    public function decisionMaker(): BelongsTo
    {
        return $this->belongsTo(User::class, 'decision_by');
    }
}
