<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// The other teacher's answer to a swap (web_hod.docx R35; answers of 18 Dec, Q4).
// The status enum is unchanged: an accepted swap is still "pending" (it waits for
// the coordinator, or the HOD for the coordinator's own), a declined one is
// "rejected" with target_declined_at set.
//
//  - target_accepted_by / target_accepted_at: who accepted and when. Approval
//    needs target_accepted_by to be the other class's teacher NOW, so an accept
//    by someone who has since lost the class doesn't count.
//  - target_declined_at: the other teacher declined; the request ended (Q4b).
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('swap_requests', function (Blueprint $table) {
            $table->foreignId('target_accepted_by')->nullable()->constrained('users');
            $table->dateTime('target_accepted_at')->nullable();
            $table->dateTime('target_declined_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('swap_requests', function (Blueprint $table) {
            $table->dropConstrainedForeignId('target_accepted_by');
            $table->dropColumn(['target_accepted_at', 'target_declined_at']);
        });
    }
};
