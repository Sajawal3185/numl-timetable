<?php

namespace Tests\Feature;

use App\Models\User;
use App\Services\DemoSeed;
use App\Services\Security;
use Illuminate\Support\Facades\Artisan;
use Tests\TestCase;

/**
 * demo:passwords: after demo:seed every activated demo account shares
 * SEED_PASSWORD; this gives each its own, prints them once, logs the old
 * sessions out, and never touches a real account.
 */
class DemoPasswordsTest extends TestCase
{
    private const SEED = 'shared-demo-pass';

    /** @return array<string, string> login ID => the password printed for it */
    private function setPasswords(): array
    {
        $this->assertSame(0, Artisan::call('demo:passwords', ['--force' => true]));
        $printed = [];
        foreach (explode("\n", Artisan::output()) as $line) {
            // | role | login ID | email | password |
            if (preg_match('/^\|\s*\w+\s*\|\s*([\w-]+)\s*\|[^|]*\|\s*([A-Za-z0-9]{16})\s*\|$/', trim($line), $m)) {
                $printed[$m[1]] = $m[2];
            }
        }

        return $printed;
    }

    public function test_each_demo_account_gets_its_own_password_and_old_sessions_end(): void
    {
        DemoSeed::run(self::SEED);
        $real = User::factory()->create(['identifier' => 'real.teacher@numl.edu.pk', 'password_hash' => Security::hashPassword('real-pass-123')]);
        $versions = User::pluck('token_version', 'identifier')->all();

        $printed = $this->setPasswords();

        $activated = array_column(array_filter(DemoSeed::USERS, fn ($u) => $u[5]), 0);
        $this->assertEqualsCanonicalizing($activated, array_keys($printed), 'every activated demo account, and only those');
        $this->assertCount(count($printed), array_unique($printed), 'no two the same');
        foreach ($printed as $identifier => $password) {
            $user = User::where('identifier', $identifier)->sole();
            $this->assertTrue(Security::verifyPassword($password, $user->password_hash), "$identifier: the printed one works");
            $this->assertFalse(Security::verifyPassword(self::SEED, $user->password_hash), "$identifier: the shared one doesn't");
            $this->assertSame($versions[$identifier] + 1, (int) $user->token_version, "$identifier: logged out");
        }
        $this->assertNull(User::where('identifier', 'se-9244331')->value('password_hash'), 'the not-activated student stays so');
        $this->assertTrue(Security::verifyPassword('real-pass-123', $real->fresh()->password_hash), 'a real account is untouched');
        $this->assertSame($versions['real.teacher@numl.edu.pk'], (int) $real->fresh()->token_version);

        $this->postJson('/api/auth/login', ['identifier' => 'adm-100001', 'password' => self::SEED])->assertUnauthorized();
        $this->postJson('/api/auth/login', ['identifier' => 'adm-100001', 'password' => $printed['adm-100001']])->assertOk();

        $again = $this->setPasswords();
        $this->assertNotSame($printed['adm-100001'], $again['adm-100001'], 'a second run gives new ones');
    }

    public function test_without_demo_accounts_it_changes_nothing(): void
    {
        $this->assertSame(1, Artisan::call('demo:passwords', ['--force' => true]));
        $this->assertStringContainsString('run demo:seed first', Artisan::output());
    }
}
