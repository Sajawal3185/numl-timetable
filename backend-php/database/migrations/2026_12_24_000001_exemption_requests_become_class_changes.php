<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// "Exemption" requests become class change requests (24 Dec). A teacher no
// longer asks to miss one date: they ask to move one of their weekly classes to
// a day and time that suits them, for the whole timetable. The coordinator
// accepts (the class moves) or rejects with a note.
//
//  suggested_*  the day and time the teacher asks for. NULL only on requests
//               made with the old one-date form: they stay as history.
//  from_*       the class's day and time before the move, so a decided request
//               still says what changed after the class itself has moved.
//  class_date   the old form's date: nullable, new requests have none.
//  notifications.type gets 'class_change_rejected' (the teacher is told why).
//
// The table keeps its old name: renaming it would only add risk to the deploy.
return new class extends Migration
{
    private const OLD_TYPES = ['schedule_changed', 'swap_requested', 'swap_approved', 'swap_rejected', 'makeup_added', 'makeup_rejected',
        'timetable_submitted', 'timetable_approved', 'timetable_rejected'];

    private const SLOT = ['suggested_day', 'suggested_start', 'suggested_end', 'from_day', 'from_start', 'from_end'];

    public function up(): void
    {
        Schema::table('teacher_exemption_requests', function (Blueprint $table) {
            $table->date('class_date')->nullable()->change();
            $table->string('suggested_day', 10)->nullable();
            $table->time('suggested_start')->nullable();
            $table->time('suggested_end')->nullable();
            $table->string('from_day', 10)->nullable();
            $table->time('from_start')->nullable();
            $table->time('from_end')->nullable();
        });
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', [...self::OLD_TYPES, 'class_change_rejected'])->change();
        });
    }

    public function down(): void
    {
        // Fails while 'class_change_rejected' notifications or requests without a date exist: remove them first.
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', self::OLD_TYPES)->change();
        });
        Schema::table('teacher_exemption_requests', function (Blueprint $table) {
            $table->date('class_date')->nullable(false)->change();
            $table->dropColumn(self::SLOT);
        });
    }
};
