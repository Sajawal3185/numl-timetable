<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Makeup requests (web_hod.docx R37, R38; answers of 18 Dec Q6, Q11). A teacher's
// own makeup (the HOD's and the coordinator's too) is "requested" until the
// coordinator, or the HOD for the coordinator's own, approves it ("scheduled") or
// rejects it ("rejected"). The coordinator and admins still book directly.
//
//  - status gets 'requested' and 'rejected'. It is a string column; MySQL has a
//    CHECK on it (2026_11_12_000013), replaced here. active_slot stays 1 only for
//    'scheduled', so a request holds no room in uq_makeup_room_slot.
//  - decided_by / decided_at / decision_note: who decided a request, when, and
//    the rejection note the teacher reads.
//  - notifications.type gets 'makeup_rejected' (the teacher is told why).
return new class extends Migration
{
    private const CHECK = 'ck_makeup_classes_makeup_status_lowercase';

    private const OLD_TYPES = ['schedule_changed', 'swap_requested', 'swap_approved', 'swap_rejected', 'makeup_added'];

    public function up(): void
    {
        if (DB::getDriverName() === 'mysql') {
            $this->mustHaveTheCheck();
            DB::statement('ALTER TABLE makeup_classes DROP CHECK '.self::CHECK);
            DB::statement('ALTER TABLE makeup_classes ADD CONSTRAINT '.self::CHECK." CHECK (status COLLATE utf8mb4_bin IN ('requested', 'scheduled', 'rejected', 'cancelled'))");
        }
        Schema::table('makeup_classes', function (Blueprint $table) {
            $table->foreignId('decided_by')->nullable()->constrained('users')->nullOnDelete();
            $table->dateTime('decided_at')->nullable();
            $table->text('decision_note')->nullable();
        });
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', [...self::OLD_TYPES, 'makeup_rejected'])->change();
        });
    }

    public function down(): void
    {
        // Fails while 'makeup_rejected' notifications or requested/rejected makeups exist: remove them first.
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', self::OLD_TYPES)->change();
        });
        Schema::table('makeup_classes', function (Blueprint $table) {
            $table->dropConstrainedForeignId('decided_by');
            $table->dropColumn(['decided_at', 'decision_note']);
        });
        if (DB::getDriverName() === 'mysql') {
            DB::statement('ALTER TABLE makeup_classes DROP CHECK '.self::CHECK);
            DB::statement('ALTER TABLE makeup_classes ADD CONSTRAINT '.self::CHECK." CHECK (status COLLATE utf8mb4_bin IN ('scheduled', 'cancelled'))");
        }
    }

    /** As 2026_12_03_000001: stop before any change, naming the CHECKs that exist, if this one doesn't. */
    private function mustHaveTheCheck(): void
    {
        $checks = DB::table('information_schema.TABLE_CONSTRAINTS')
            ->where('TABLE_SCHEMA', DB::getDatabaseName())->where('TABLE_NAME', 'makeup_classes')
            ->where('CONSTRAINT_TYPE', 'CHECK')->pluck('CONSTRAINT_NAME')->all();
        if (! in_array(self::CHECK, $checks, true)) {
            throw new RuntimeException('makeup_classes has no CHECK named '.self::CHECK.'; it has: '
                .($checks === [] ? 'none' : implode(', ', $checks)).'. Nothing was changed.');
        }
    }
};
