<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * This repository is the Timetable only (split 14 Dec). The Archive (past
 * papers, lecture materials, the GPA calculator's saved grades and the software
 * list) stays in the timetable-automation repository with its own database, so
 * its four tables go here, with the Archive's notification types.
 *
 * Only for this repository's own, new database. If any of the tables still has
 * rows, this is a database the Archive uses (the original service's): it stops
 * before changing anything, so pointing this repository at the wrong database
 * can't delete past papers, lectures, grades or software.
 */
return new class extends Migration
{
    private const TABLES = ['exam_papers', 'lecture_materials', 'software_resources', 'grade_records'];

    public function up(): void
    {
        $used = array_values(array_filter(self::TABLES, fn ($t) => Schema::hasTable($t) && DB::table($t)->exists()));
        if ($used !== []) {
            throw new RuntimeException('This database still has Archive data ('.implode(', ', $used).'). '
                .'The Timetable repository needs its own new database: change DB_URL. Nothing was changed.');
        }

        foreach (self::TABLES as $table) {
            Schema::dropIfExists($table);
        }
        DB::table('notifications')->whereIn('type', ['upload_pending', 'upload_approved', 'upload_rejected'])->delete();
    }

    public function down(): void
    {
        // Not undone: the Archive's tables and data live in the other repository.
    }
};
