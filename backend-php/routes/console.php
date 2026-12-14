<?php

use App\Models\User;
use App\Services\DemoRemove;
use App\Services\DemoSeed;
use App\Services\Security;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

/*
| What the container runs on every start (docker/start.sh), instead of a bare
| "migrate --force":
|
| 1. Refuses to touch FastAPI's database. That one has Alembic's
|    alembic_version table; Laravel's tables must never be created next to it.
| 2. On MySQL, holds a database lock while migrating, so two containers that
|    start at the same moment (more than one instance) take turns instead of
|    running the same migration twice. The second one then has nothing to do.
*/
Artisan::command('migrate:deploy', function () {
    if (Schema::hasTable('alembic_version')) {
        $this->error("This is FastAPI's database (it has alembic_version). Point DB_URL at timetable_php instead.");

        return 1;
    }

    $mysql = DB::getDriverName() === 'mysql';
    $lock = 'timetable_php_migrate';
    if ($mysql && (int) DB::scalar('SELECT GET_LOCK(?, 600)', [$lock]) !== 1) {
        $this->error('Another container held the migration lock for 10 minutes; giving up.');

        return 1;
    }

    try {
        return $this->call('migrate', ['--force' => true]);
    } finally {
        if ($mysql) {
            DB::scalar('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }
})->purpose('Migrate on deploy: never FastAPI\'s database, one container at a time');

/*
| The demo data (port of backend/scripts/seed.py). From backend-php/:
|
|   php artisan demo:seed            first load; safe to repeat
|   php artisan demo:seed --reset    before every demo run: DELETES every swap request,
|                                    makeup class and notification, reloads the demo
|                                    timetable, resets the demo passwords
|
| Every activated demo account gets SEED_PASSWORD (.env, 8+ characters).
*/
Artisan::command('demo:seed {--reset : delete ALL swaps, makeups and notifications and reload the demo timetable}', function () {
    if (Schema::hasTable('alembic_version')) {
        $this->error("This is FastAPI's database (it has alembic_version). Point DB_URL at timetable_php instead.");

        return 1;
    }
    $password = (string) config('timetable.seed_password');
    if (mb_strlen($password) < DemoSeed::MIN_PASSWORD) {
        $this->error('Set SEED_PASSWORD ('.DemoSeed::MIN_PASSWORD.'+ characters): it becomes the password of every demo account.');

        return 2;
    }

    $done = DemoSeed::run($password, (bool) $this->option('reset'));

    $this->info("Seed finished: {$done['added']} rows added, {$done['timetable_entries']} timetable entries loaded.");
    if ($this->option('reset')) {
        $this->info("Reset removed {$done['swaps_deleted']} swap requests, {$done['makeups_deleted']} makeup classes "
            ."and {$done['notifications_deleted']} notifications.");
    }
    $this->line('Accounts (password = SEED_PASSWORD, except the last one, which is not activated).');
    $this->line('Next: php artisan demo:passwords gives each of them its own password.');
    foreach (DemoSeed::USERS as [$identifier, $name, $role]) {
        $this->line(sprintf('  %-8s %-12s %s', $role, $identifier, $name));
    }

    return 0;
})->purpose('Load the demo data (--reset: back to the starting state)');

/*
| Gives every activated demo account its OWN random password (16 characters) and
| prints the list once. Run it after demo:seed: the seed gives all of them
| SEED_PASSWORD, and the demo's login IDs are in this public repository, so one
| shared password would be all that guards the demo admin (adm-100001).
|
|   php artisan demo:passwords           shows the database, asks, then sets them
|   php artisan demo:passwords --force   no question (scripts only)
|
| Running it again gives new passwords. Everyone logged in as a demo account is
| logged out (token_version). Real accounts are never touched. A later
| demo:seed --reset puts SEED_PASSWORD back on all of them: run this again then.
*/
Artisan::command('demo:passwords {--force : do not ask first}', function () {
    $db = DB::connection();
    $host = (string) ($db->getConfig('host') ?? '');
    $this->line('Database: '.$db->getDriverName().' / '.($host !== '' ? $host.' / ' : '').$db->getDatabaseName());

    $accounts = User::whereIn('identifier', array_column(DemoSeed::USERS, 0))->whereNotNull('password_hash')
        ->orderBy('id')->get();
    if ($accounts->isEmpty()) {
        $this->warn('No activated demo accounts here: run demo:seed first.');

        return 1;
    }
    if (! $this->option('force') && ! $this->confirm('Give these '.$accounts->count().' demo accounts new passwords?', false)) {
        $this->warn('Nothing was changed.');

        return 1;
    }

    $rows = DB::transaction(fn () => $accounts->map(function (User $user) {
        // Letters and digits only (no symbols to mistype), 16 long: over the admin minimum too.
        $password = Str::password(16, symbols: false);
        $user->forceFill(['password_hash' => Security::hashPassword($password),
            'token_version' => (int) $user->token_version + 1])->save();

        return [$user->role, $user->identifier, $user->email ?? '', $password];
    })->all());

    $this->table(['Role', 'Login ID', 'Email (students log in with it)', 'Password'], $rows);
    $this->warn('Shown once, not saved anywhere. Give each person only the account they need, privately.');

    return 0;
})->purpose('Give each demo account its own random password and print them once');

/*
| Takes the demo data off a database that has real data now (App\Services\DemoRemove):
|
|   php artisan demo:remove           shows the database, asks, then removes
|   php artisan demo:remove --force   no question (scripts only)
|
| Real data stays, and so does a demo account that made something real (switched off).
*/
Artisan::command('demo:remove {--force : do not ask first}', function () {
    if (Schema::hasTable('alembic_version')) {
        $this->error("This is FastAPI's database (it has alembic_version). Point DB_URL at timetable_php instead.");

        return 1;
    }
    $db = DB::connection();
    $host = (string) ($db->getConfig('host') ?? '');
    $this->line('Database: '.$db->getDriverName().' / '.($host !== '' ? $host.' / ' : '').$db->getDatabaseName());
    $this->line('This deletes the demo accounts (admin adm-100001, HOD Ms. Sara Khan, coordinator Mr. Kamran Shah, ...), their');
    $this->line('teacher records, the demo sections BSSE-5A, BSSE-5B and BSCS-3A with their timetable, swaps and makeups,');
    $this->line('and the demo courses and rooms nothing real uses. Students in those sections choose their section again.');
    if (! $this->option('force') && ! $this->confirm('Remove the demo data from this database?', false)) {
        $this->warn('Nothing was removed.');

        return 2;
    }

    $done = DemoRemove::run();

    $this->info("Removed: {$done['entries']} demo classes, {$done['swaps']} swap requests, {$done['makeups']} makeup classes, "
        ."{$done['notifications']} notifications, {$done['sections']} sections, {$done['teachers']} teacher records, "
        ."{$done['courses']} courses, {$done['rooms']} rooms.");
    $this->line('Accounts deleted: '.(implode(', ', $done['accounts_deleted']) ?: 'none'));
    if ($done['accounts_switched_off'] !== []) {
        $this->line('Accounts switched off (they made something real, kept with it): '.implode(', ', $done['accounts_switched_off']));
    }
    $this->line("Students who now choose their section on My Timetable: {$done['students_without_section']}");
    foreach ($done['kept'] as $line) {
        $this->line("Kept: $line");
    }

    return 0;
})->purpose('Remove the demo data from a database that has real data');
