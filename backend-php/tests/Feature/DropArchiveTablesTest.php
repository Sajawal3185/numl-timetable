<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use RuntimeException;
use Tests\TestCase;

/**
 * 2026_12_14_000001_drop_archive_tables: the Timetable's own database loses the
 * Archive's empty tables, but a database that still holds Archive data (the
 * original service's) is refused before anything changes.
 */
class DropArchiveTablesTest extends TestCase
{
    private function migration(): object
    {
        return require database_path('migrations/2026_12_14_000001_drop_archive_tables.php');
    }

    public function test_a_database_with_archive_data_is_refused_and_left_as_it_is(): void
    {
        Schema::create('software_resources', function ($table) {
            $table->id();
            $table->string('name');
        });
        DB::table('software_resources')->insert(['name' => 'VS Code']);

        try {
            $this->migration()->up();
            $this->fail('expected the migration to stop');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('still has Archive data (software_resources)', $e->getMessage());
        }
        $this->assertSame(1, DB::table('software_resources')->count(), 'nothing was dropped');
    }

    public function test_empty_archive_tables_are_dropped(): void
    {
        Schema::create('exam_papers', function ($table) {
            $table->id();
        });

        $this->migration()->up();

        $this->assertFalse(Schema::hasTable('exam_papers'));
    }
}
