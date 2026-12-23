<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class TeacherExemptionRequest extends Model
{
    protected $fillable = [
        'teacher_id',
        'timetable_entry_id',
        'class_date',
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
