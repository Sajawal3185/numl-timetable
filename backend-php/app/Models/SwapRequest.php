<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** swap_requests table (backend/app/models/swap_request.py). */
class SwapRequest extends Model
{
    use HasFactory;

    public const UPDATED_AT = null;

    /** The values of Python's SwapStatus enum. */
    public const STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];

    protected $fillable = [
        'requester_teacher_id', 'entry_id', 'target_entry_id', 'status', 'reason',
        'decided_by', 'decided_at', 'decision_note',
        'target_accepted_by', 'target_accepted_at', 'target_declined_at',
    ];

    protected function casts(): array
    {
        return [
            'requester_teacher_id' => 'integer',
            'entry_id' => 'integer',
            'target_entry_id' => 'integer',
            'decided_by' => 'integer',
            'decided_at' => 'datetime',
            'target_accepted_by' => 'integer',
            'target_accepted_at' => 'datetime',
            'target_declined_at' => 'datetime',
            'created_at' => 'datetime',
        ];
    }

    public function requester(): BelongsTo
    {
        return $this->belongsTo(Teacher::class, 'requester_teacher_id');
    }

    public function entry(): BelongsTo
    {
        return $this->belongsTo(TimetableEntry::class, 'entry_id');
    }

    public function targetEntry(): BelongsTo
    {
        return $this->belongsTo(TimetableEntry::class, 'target_entry_id');
    }

    /**
     * The account that must accept this swap before it is decided: the other
     * class's teacher now, unless they have no account (Q4a) or are the
     * requester (two of their own classes). Null: nobody has to.
     */
    public function targetUserId(): ?int
    {
        $userId = $this->targetEntry?->teacher?->user_id;

        return $userId !== null && $userId !== $this->requester?->user_id ? (int) $userId : null;
    }

    /** awaiting_teacher, awaiting_approval, approved, rejected, declined, cancelled */
    public function stage(): string
    {
        if ($this->status !== 'pending') {
            return $this->status === 'rejected' && $this->target_declined_at !== null ? 'declined' : $this->status;
        }
        $target = $this->targetUserId();

        return $target !== null && $this->target_accepted_by !== $target ? 'awaiting_teacher' : 'awaiting_approval';
    }

    public function decider(): BelongsTo
    {
        return $this->belongsTo(User::class, 'decided_by');
    }
}
