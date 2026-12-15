<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Teacher consent for swaps (16 Dec). A swap request now waits for the other
 * class's teacher before an approver sees it.
 *
 * swap_requests.status, two new values:
 *   waiting_teacher  sent; the other teacher hasn't answered yet (new default)
 *   declined         the other teacher said no
 * notifications.type, new values: swap_accepted, swap_declined, swap_cancelled.
 */
return new class extends Migration
{
    private const OLD_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];

    private const NEW_STATUSES = ['waiting_teacher', 'pending', 'approved', 'rejected', 'declined', 'cancelled'];

    /** As left by 2026_11_29_000001 (the upload_* values are still allowed, though no longer used). */
    private const OLD_TYPES = ['schedule_changed', 'swap_requested', 'swap_approved', 'swap_rejected', 'makeup_added',
        'upload_pending', 'upload_approved', 'upload_rejected'];

    private const ADDED_TYPES = ['swap_accepted', 'swap_declined', 'swap_cancelled'];

    public function up(): void
    {
        Schema::table('swap_requests', function (Blueprint $table) {
            $table->enum('status', self::NEW_STATUSES)->default('waiting_teacher')->change();
        });
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', [...self::OLD_TYPES, ...self::ADDED_TYPES])->change();
        });
    }

    public function down(): void
    {
        DB::table('swap_requests')->where('status', 'waiting_teacher')->update(['status' => 'pending']);
        DB::table('swap_requests')->where('status', 'declined')->update(['status' => 'rejected']);
        DB::table('notifications')->whereIn('type', self::ADDED_TYPES)->delete();
        Schema::table('swap_requests', function (Blueprint $table) {
            $table->enum('status', self::OLD_STATUSES)->default('pending')->change();
        });
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', self::OLD_TYPES)->change();
        });
    }
};