<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * A department's timetable draft (web_hod.docx R8-R22): the coordinator's
 * changes, waiting for the HOD. See 2026_12_18_000003_add_timetable_drafts.
 */
class TimetableDraft extends Model
{
    public const STATUSES = ['draft', 'pending', 'rejected', 'approved', 'discarded'];

    /** Still open: one of these per department at most (Q3). */
    public const OPEN = ['draft', 'pending', 'rejected'];

    /** The coordinator may change it: being edited, or back from the HOD. */
    public const EDITABLE = ['draft', 'rejected'];

    protected $fillable = ['department_id', 'status', 'replaces', 'base_fingerprint', 'created_by', 'submitted_by', 'submitted_at',
        'decided_by', 'decided_at', 'decision_note'];

    protected function casts(): array
    {
        return [
            'department_id' => 'integer',
            'replaces' => 'boolean',
            'created_by' => 'integer',
            'submitted_by' => 'integer',
            'decided_by' => 'integer',
            'submitted_at' => 'datetime',
            'decided_at' => 'datetime',
            'created_at' => 'datetime',
            'updated_at' => 'datetime',
        ];
    }

    public function department(): BelongsTo
    {
        return $this->belongsTo(Department::class);
    }

    public function entries(): HasMany
    {
        return $this->hasMany(TimetableDraftEntry::class, 'draft_id');
    }

    public function submitter(): BelongsTo
    {
        return $this->belongsTo(User::class, 'submitted_by');
    }

    public function decider(): BelongsTo
    {
        return $this->belongsTo(User::class, 'decided_by');
    }
}
