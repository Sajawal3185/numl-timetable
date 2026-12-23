
<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('teacher_exemption_requests', function (Blueprint $table) {
            $table->id();

            // Teacher who submits the request
            $table->foreignId('teacher_id')
                ->constrained('teachers')
                ->restrictOnDelete();

            // The scheduled class for which exemption is requested
            $table->foreignId('timetable_entry_id')
                ->nullable()
                ->constrained('timetable_entries')
                ->nullOnDelete();

            // One particular date only
            $table->date('class_date');

            // Teacher's reason
            $table->text('reason');

            // pending, approved or rejected
            $table->string('status', 20)->default('pending');

            // Coordinator who makes the decision
            $table->foreignId('decision_by')
                ->nullable()
                ->constrained('users')
                ->nullOnDelete();

            // Coordinator's explanation
            $table->text('decision_note')->nullable();

            // When coordinator made the decision
            $table->dateTime('decided_at')->nullable();

            $table->timestamps();

            // Faster filtering for teacher and coordinator dashboards
            $table->index(
                ['teacher_id', 'status'],
                'ix_exemption_teacher_status'
            );

            $table->index(
                ['class_date', 'status'],
                'ix_exemption_date_status'
            );
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('teacher_exemption_requests');
    }
};
