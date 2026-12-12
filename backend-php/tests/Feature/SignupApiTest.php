<?php

namespace Tests\Feature;

use App\Exceptions\EmailException;
use App\Models\Department;
use App\Models\EmailCode;
use App\Models\PendingSignup;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Rules\PersonName;
use App\Services\EmailCodes;
use App\Services\EmailSender;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Port of #93's backend/tests/test_signup.py. Emails aren't sent: EmailSender is
 * replaced by an outbox, and the tests read the 6-digit code out of the text,
 * exactly like a person would.
 */
class SignupApiTest extends TestCase
{
    private const STUDENT = 'numl-f24-26789@numls.edu.pk';

    private const STAFF = 'ali.khan@numl.edu.pk';

    private const PASSWORD = 'long-enough-1';

    /** @var list<array{to: string, text: string}> */
    private array $outbox = [];

    private bool $mailFails = false;

    private Department $se;

    private Department $cs;

    private Section $sec;

    private Section $other;

    protected function setUp(): void
    {
        parent::setUp();

        $test = $this;
        $this->instance(EmailSender::class, new class($test) extends EmailSender
        {
            public function __construct(private SignupApiTest $test) {}

            public function send(string $to, string $subject, string $text): void
            {
                $this->test->record($to, $text);
            }
        });

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
        $this->sec = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $this->se->id]);
        $this->other = Section::factory()->create(['name' => 'BSCS-3B', 'department_id' => $this->cs->id]);

        // What config/timetable.php ships (test_teachers_sign_up_with_a_numl_email),
        // set here so a developer's SIGNUP_STAFF_DOMAINS can't change the tests.
        config(['timetable.signup.staff_domains' => ['numl.edu.pk']]);
    }

    // ------------------------------------------------------------ who may sign up

    public function test_teachers_sign_up_with_a_numl_email(): void
    {
        // the shipped default, when Render sets nothing (decided 3 Dec)
        // env() reads all three places, so all three are cleared and all three put back
        $env = getenv('SIGNUP_STAFF_DOMAINS');
        $saved = [$_ENV['SIGNUP_STAFF_DOMAINS'] ?? null, $_SERVER['SIGNUP_STAFF_DOMAINS'] ?? null];
        putenv('SIGNUP_STAFF_DOMAINS');
        unset($_ENV['SIGNUP_STAFF_DOMAINS'], $_SERVER['SIGNUP_STAFF_DOMAINS']);
        try {
            $shipped = (require config_path('timetable.php'))['signup']['staff_domains'];
        } finally {
            if ($env !== false) {
                putenv("SIGNUP_STAFF_DOMAINS=$env");
            }
            if ($saved[0] !== null) {
                $_ENV['SIGNUP_STAFF_DOMAINS'] = $saved[0];
            }
            if ($saved[1] !== null) {
                $_SERVER['SIGNUP_STAFF_DOMAINS'] = $saved[1];
            }
        }
        $this->assertSame(['numl.edu.pk'], $shipped);

        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202)->assertJsonPath('kind', 'staff');
        $this->verify(self::STAFF)->assertOk()->assertJsonPath('user.role', 'teacher')
            ->assertJsonPath('user.department_id', $this->se->id)->assertJsonPath('user.identifier', self::STAFF);
    }

    public function test_an_empty_staff_list_makes_signup_students_only(): void
    {
        config(['timetable.signup.staff_domains' => []]);   // SIGNUP_STAFF_DOMAINS= on Render

        $res = $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(400);
        $this->assertSame('Signup is for students. Use your NUML student email (ending in @numls.edu.pk or @numlit.edu.pk).',
            $res->json('detail'));
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(400);
        $this->assertSame([0, []], [PendingSignup::count(), $this->outbox]);

        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(202);   // students still can
    }

    public function test_a_teacher_is_linked_to_the_record_with_their_email(): void
    {
        // a coordinator's teachers list gave the record this email (DepartmentImport)
        $record = Teacher::factory()->create(['name' => 'Mr. Ali Khan', 'department_id' => $this->se->id, 'email' => self::STAFF]);
        Teacher::factory()->create(['name' => 'Someone Else', 'department_id' => $this->se->id]);

        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $this->verify(self::STAFF)->assertOk()->assertJsonPath('user.teacher_id', $record->id);
    }

    public function test_closing_staff_signup_stops_open_signups_too(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $code = $this->lastCode(self::STAFF);

        config(['timetable.signup.staff_domains' => []]);   // closed while the code is in the inbox
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(400);
        $this->postJson('/api/auth/verify-email', ['email' => self::STAFF, 'code' => $code])->assertStatus(400)
            ->assertJsonPath('detail', 'Signup is for students. Use your NUML student email (ending in @numls.edu.pk or @numlit.edu.pk).');
        $this->assertSame(0, User::where('email', self::STAFF)->count());
    }

    public function test_staff_domains_match_exactly(): void
    {
        foreach (['x@fakenuml.edu.pk', 'x@mail.numl.edu.pk', 'x@numl.edu.pk.evil.com', 'x@numl.edu', 'x@NUML.EDU.PK.'] as $email) {
            $this->postJson('/api/auth/signup', $this->staffBody(['email' => $email]))->assertStatus(400);
        }
        $this->assertSame([0, []], [PendingSignup::count(), $this->outbox]);
    }

    public function test_a_staff_email_is_lowercased_and_the_role_is_never_taken_from_the_body(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['email' => 'Ali.Khan@NUML.edu.pk', 'role' => 'admin', 'kind' => 'student']))
            ->assertStatus(202)->assertJsonPath('email', self::STAFF)->assertJsonPath('kind', 'staff');
        $this->verify(self::STAFF)->assertOk()->assertJsonPath('user.role', 'teacher');
    }

    public function test_a_plus_in_a_staff_email_is_refused(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['email' => 'ali.khan+2@numl.edu.pk']))->assertStatus(400)
            ->assertExactJson(['detail' => 'Use your NUML email as it is, without a "+" part.']);
        $this->assertSame([], $this->outbox);
    }

    /** Called by the fake sender. */
    public function record(string $to, string $text): void
    {
        if ($this->mailFails) {
            throw new EmailException('provider down');
        }
        $this->outbox[] = ['to' => $to, 'text' => $text];
    }

    // ------------------------------------------------------------ signup options

    public function test_signup_options_lists_departments_and_sections(): void
    {
        $data = $this->getJson('/api/auth/signup-options')->assertOk()->json();

        $this->assertSame(['CS', 'SE'], array_column($data['departments'], 'code'));   // by name
        $this->assertEqualsCanonicalizing(
            ['BSSE-5A' => $this->se->id, 'BSCS-3B' => $this->cs->id],
            array_column($data['sections'], 'department_id', 'name'),
        );
        $this->assertSame([true, ['numl.edu.pk']], [$data['staff_signup'], $data['staff_domains']]);
    }

    public function test_signup_options_say_when_teacher_signup_is_closed(): void
    {
        config(['timetable.signup.staff_domains' => []]);   // SIGNUP_STAFF_DOMAINS= on Render

        $this->getJson('/api/auth/signup-options')->assertOk()
            ->assertJsonPath('staff_signup', false)->assertJsonPath('staff_domains', []);
    }

    // ------------------------------------------------------------ student and staff signup

    public function test_student_signup_creates_a_logged_in_student(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(202)
            ->assertExactJson(['email' => self::STUDENT, 'kind' => 'student', 'expires_in' => 600]);
        $this->assertSame(0, User::count());   // nothing is an account before the code

        $res = $this->verify(self::STUDENT)->assertOk();
        $user = $res->json('user');
        $this->assertSame(['student', 'numl-f24-26789'], [$user['role'], $user['identifier']]);
        $this->assertSame([$this->sec->id, $this->se->id], [$user['section_id'], $user['department_id']]);

        $this->withToken($res->json('token'))->getJson('/api/auth/me')->assertOk()->assertJsonPath('id', $user['id']);
        $row = User::find($user['id']);
        $this->assertSame([self::STUDENT, 'se-9244330', '26789'], [$row->email, $row->roll_number, $row->sys_id]);
        $this->assertNotNull($row->email_verified_at);
        $this->assertNotSame(self::PASSWORD, $row->password_hash);
        $this->assertSame([0, 0], [PendingSignup::count(), EmailCode::count()]);   // the code is single use
    }

    public function test_staff_signup_is_a_teacher_with_no_approval_step(): void
    {
        $this->assertSame('staff', $this->postJson('/api/auth/signup', $this->staffBody())->json('kind'));

        $user = $this->verify(self::STAFF)->assertOk()->json('user');
        $this->assertSame(['teacher', self::STAFF], [$user['role'], $user['identifier']]);
        $this->assertNull($user['teacher_id']);   // an admin links them later
        $this->assertNull($user['section_id']);
        $this->login(self::STAFF)->assertOk();    // can log in at once
    }

    public function test_numlit_campus_student_signs_up_as_a_student(): void
    {
        $email = 'numl-isb-f25-23367@numlit.edu.pk';
        $this->postJson('/api/auth/signup', $this->studentBody(['email' => '  NUML-ISB-F25-23367@numlit.edu.pk ']))->assertStatus(202)
            ->assertJsonPath('email', $email)->assertJsonPath('kind', 'student');

        $user = $this->verify($email)->assertOk()->json('user');
        $this->assertSame(['student', 'numl-isb-f25-23367'], [$user['role'], $user['identifier']]);
        $this->assertSame('23367', User::find($user['id'])->sys_id);
        $this->login('NUML-ISB-F25-23367')->assertOk();   // the ID part
        $this->login($email)->assertOk();                 // or the full email
    }

    #[DataProvider('unknownStudentEmails')]
    public function test_a_student_domain_email_that_fits_no_pattern_is_refused(string $email): void
    {
        $res = $this->postJson('/api/auth/signup', $this->staffBody(['email' => $email]))->assertStatus(400);

        $this->assertStringContainsString('not in a format we know', $res->json('detail'));
        $this->assertSame([0, []], [PendingSignup::count(), $this->outbox]);   // never a teacher by accident
    }

    public static function unknownStudentEmails(): array
    {
        // a staff-looking name on a student domain; the numls shape on numlit and back; no sys id
        return [['ali.khan@numls.edu.pk'], ['someone@numlit.edu.pk'], ['numl-f24-26789@numlit.edu.pk'],
            ['numl-isb-f25-23367@numls.edu.pk'], ['numl-f24-@numls.edu.pk']];
    }

    public function test_a_new_student_format_needs_only_a_config_line(): void
    {
        config(['timetable.signup.student_patterns' => [...config('timetable.signup.student_patterns'),
            '/^numl-lhr-(?<sysid>\d+)@numls\.edu\.pk$/D']]);

        $this->postJson('/api/auth/signup', $this->studentBody(['email' => 'numl-lhr-555@numls.edu.pk']))
            ->assertStatus(202)->assertJsonPath('kind', 'student');
    }

    public function test_role_is_never_taken_from_the_request(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['role' => 'admin']));

        $this->assertSame('teacher', $this->verify(self::STAFF)->json('user.role'));
    }

    public function test_login_works_with_the_id_or_the_full_email(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody());
        $this->verify(self::STUDENT);

        $this->login('numl-f24-26789')->assertOk();
        $this->login('  NUML-F24-26789@numls.edu.pk ')->assertOk();
        $this->login(self::STUDENT, 'wrong-password')->assertUnauthorized()->assertExactJson(['detail' => 'Invalid credentials']);
    }

    #[DataProvider('foreignEmails')]
    public function test_only_numl_emails_can_sign_up(string $email): void
    {
        $res = $this->postJson('/api/auth/signup', $this->studentBody(['email' => $email]))->assertStatus(400);

        $this->assertStringContainsString('NUML email', $res->json('detail'));
        $this->assertSame([], $this->outbox);
    }

    public static function foreignEmails(): array
    {
        return [['sara@gmail.com'], ['numl-f24-1@numls.edu.pk.evil.com'], ['a b@numls.edu.pk'], ['@numls.edu.pk'],
            ["numl-f24-1@numls.edu.pk\nx"], ['ali@numl.edu.pk.evil.com'], ['ali@evilnuml.edu.pk'], ['a@b@numl.edu.pk']];
    }

    #[DataProvider('badStudentDetails')]
    public function test_student_details_are_checked(array $changes, string $message): void
    {
        $res = $this->postJson('/api/auth/signup', $this->studentBody($changes))->assertStatus(422);

        $this->assertStringContainsString($message, $res->json('detail'));
        $this->assertSame([], $this->outbox);
    }

    public static function badStudentDetails(): array
    {
        return [
            [['roll_number' => '9244330'], 'Roll number'],
            [['roll_number' => null], 'Roll number'],
            [['section_id' => null], 'section'],
            [['section_id' => 9999], 'section'],
        ];
    }

    #[DataProvider('badNames')]
    public function test_a_name_needs_two_letters_and_no_numbers(string $name): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['name' => $name]))->assertStatus(422)
            ->assertJsonPath('detail.0.msg', PersonName::MESSAGE);
        $this->assertSame([], $this->outbox);
    }

    public static function badNames(): array
    {
        // "-1" is what a teacher really typed (12 Dec)
        return [['-1'], ['1'], ['A'], ['12345'], ['Ali 2'], ['.'], ['- -'], ['Ali@Khan']];
    }

    #[DataProvider('goodNames')]
    public function test_real_names_pass(string $name): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['name' => $name]))->assertStatus(202);
        $this->assertSame(trim($name), PendingSignup::sole()->name);
    }

    public static function goodNames(): array
    {
        return [['Ali'], ['Dr. Safi Ullah Nasir'], ["O'Neil"], ['Farrukh Zain-Ul-Abideen'], ['عائشہ اروج'], [' Ayesha Arooj ']];
    }

    public function test_section_must_belong_to_the_chosen_department(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody(['section_id' => $this->other->id]))->assertStatus(422);
    }

    public function test_unknown_department_and_short_password_are_refused(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['department_id' => 9999]))->assertStatus(422)
            ->assertExactJson(['detail' => 'Choose your department.']);
        $this->postJson('/api/auth/signup', $this->staffBody(['password' => 'short']))->assertStatus(422);
        $this->postJson('/api/auth/signup', $this->staffBody(['password' => str_repeat('a', 73)]))->assertStatus(422);
    }

    public function test_an_email_that_has_an_account_gets_409(): void
    {
        User::factory()->role('teacher')->create(['identifier' => self::STAFF, 'email' => self::STAFF]);

        $res = $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(409);
        $this->assertStringContainsString('already has an account', $res->json('detail'));
        $this->assertSame([], $this->outbox);
    }

    // ------------------------------------------------------------ codes

    public function test_codes_are_stored_hashed(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());

        $row = EmailCode::sole();
        $this->assertStringNotContainsString($this->lastCode(self::STAFF), $row->code_hash);
        $this->assertSame(64, strlen($row->code_hash));
    }

    public function test_wrong_code_then_lockout_after_five_tries(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $good = $this->lastCode(self::STAFF);
        $bad = $good !== '000000' ? '000000' : '111111';

        for ($i = 0; $i < 4; $i++) {
            $this->verify(self::STAFF, $bad)->assertStatus(400);
        }
        $this->verify(self::STAFF, $bad)->assertStatus(429);
        // even the right code is refused once the limit is reached
        $this->verify(self::STAFF, $good)->assertStatus(429)->assertExactJson(['detail' => 'Too many attempts. Try again later.']);

        // locked for an hour from the 5th wrong try; later tries don't count or move it
        $row = EmailCode::sole();
        $this->assertSame(5, $row->attempts);
        $this->assertEqualsWithDelta(now('UTC')->addHour()->getTimestamp(), $row->locked_until->getTimestamp(), 5);
    }

    public function test_the_right_code_works_on_the_last_try(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        EmailCode::query()->update(['attempts' => 4]);   // 4 wrong tries so far

        $this->verify(self::STAFF)->assertOk();
    }

    public function test_wrong_tries_carry_over_to_a_new_code_for_an_hour(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $bad = fn () => $this->lastCode(self::STAFF) !== '000000' ? '000000' : '111111';

        for ($i = 0; $i < 3; $i++) {
            $this->verify(self::STAFF, $bad())->assertStatus(400);
        }
        // a new code (resend, or starting the signup again) does not give 5 fresh tries
        $this->makeOlder(EmailCode::class, 61, self::STAFF);
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(202);
        $this->verify(self::STAFF, $bad())->assertStatus(400);
        $this->verify(self::STAFF, $bad())->assertStatus(429);   // the 5th: locked
    }

    public function test_no_new_code_while_a_fifth_wrong_try_is_still_setting_its_lock(): void
    {
        // check() has counted the 5th wrong try but not yet written locked_until
        $this->postJson('/api/auth/signup', $this->staffBody());
        EmailCode::query()->update(['attempts' => 5]);
        $sent = count($this->outbox);

        $this->travel(2)->minutes();
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(429)
            ->assertExactJson(['detail' => 'Too many attempts. Try again later.']);
        $this->assertCount($sent, $this->outbox);
        $this->assertSame(5, EmailCode::sole()->attempts);   // not overwritten
    }

    public function test_five_tries_with_no_lock_heal_into_a_lock(): void
    {
        // a request died between counting the 5th wrong try and writing its lock
        $this->postJson('/api/auth/signup', $this->staffBody());
        EmailCode::query()->update(['attempts' => 5]);

        $this->verify(self::STAFF)->assertStatus(429);
        $this->assertEqualsWithDelta(now('UTC')->addHour()->getTimestamp(), EmailCode::sole()->locked_until->getTimestamp(), 5);

        $this->travel(61)->minutes();   // so it ends like any other lock
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $this->verify(self::STAFF)->assertOk();
    }

    public function test_two_first_forgot_requests_at_once_both_get_202(): void
    {
        $this->member();
        // The other request inserts its code row just before this one does.
        EmailCode::creating(function (EmailCode $code) {
            DB::table('email_codes')->insert([...$code->getAttributes(), 'code_hash' => str_repeat('0', 64)]);
        });

        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202)
            ->assertExactJson(['detail' => 'If that account exists, we sent a code to its email.']);
        $this->assertSame([], $this->outbox);   // the other request is the one sending
    }

    public function test_two_first_signups_at_once_get_409_not_500(): void
    {
        EmailCode::creating(function (EmailCode $code) {
            DB::table('email_codes')->insert([...$code->getAttributes(), 'code_hash' => str_repeat('0', 64)]);
        });

        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(409)
            ->assertExactJson(['detail' => 'A signup for this email is already in progress.']);
    }

    public function test_tries_below_five_are_forgotten_an_hour_after_the_last_code(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $bad = $this->lastCode(self::STAFF) !== '000000' ? '000000' : '111111';
        for ($i = 0; $i < 4; $i++) {
            $this->verify(self::STAFF, $bad)->assertStatus(400);
        }

        $this->travel(61)->minutes();
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $this->assertSame(0, EmailCode::sole()->attempts);
    }

    public function test_no_code_is_sent_while_locked_and_the_lock_ends_on_time(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $bad = $this->lastCode(self::STAFF) !== '000000' ? '000000' : '111111';
        for ($i = 0; $i < 5; $i++) {
            $this->verify(self::STAFF, $bad);
        }
        $sent = count($this->outbox);
        $locked = ['detail' => 'Too many attempts. Try again later.'];

        // Someone keeps asking for new codes for this email: refused, nothing sent,
        // and the lock does not move (it used to restart with every new code).
        $this->travel(2)->minutes();
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(429)->assertExactJson($locked);
        $this->travel(57)->minutes();   // 59 minutes after the 5th wrong try
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(429)->assertExactJson($locked);
        $this->assertCount($sent, $this->outbox);
        $this->assertSame(1, PendingSignup::count());   // the refused signup changed nothing

        $this->travel(2)->minutes();    // the hour is over: a fresh start
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $this->assertSame([0, null], [EmailCode::sole()->attempts, EmailCode::sole()->locked_until]);
        $this->verify(self::STAFF)->assertOk();
    }

    public function test_forgot_password_sends_nothing_while_locked(): void
    {
        $this->member();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT]);
        $bad = $this->lastCode(self::STUDENT) !== '000000' ? '000000' : '111111';
        $body = ['identifier' => self::STUDENT, 'code' => $bad, 'new_password' => 'brand-new-pass'];
        for ($i = 0; $i < 5; $i++) {
            $this->postJson('/api/auth/reset-password', $body);
        }
        $this->outbox = [];

        $this->travel(2)->minutes();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202)
            ->assertExactJson(['detail' => 'If that account exists, we sent a code to its email.']);   // the same answer
        $this->assertSame([], $this->outbox);

        $this->travel(60)->minutes();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202);
        $this->postJson('/api/auth/reset-password', [...$body, 'code' => $this->lastCode(self::STUDENT)])->assertOk();
    }

    public function test_a_roll_number_with_an_account_gets_409(): void
    {
        $taken = 'This roll number already has an account. Log in instead, or ask an admin if it is not yours.';
        $owner = User::factory()->role('student')->create(['roll_number' => 'se-9244330']);
        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(409)->assertExactJson(['detail' => $taken]);

        // trimmed (a pasted no-break space too) and lowercased before the check
        $this->postJson('/api/auth/signup', $this->studentBody(['roll_number' => " SE-9244330\u{00A0}"]))->assertStatus(409);

        // a roster student's identifier is their roll number
        $owner->forceFill(['roll_number' => null, 'identifier' => 'se-9244330'])->save();
        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(409);
        $this->assertSame([], $this->outbox);
    }

    public function test_the_roll_number_migration_lists_duplicates_instead_of_failing_bare(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            // MySQL's case-insensitive index already refuses the rows this test needs
            $this->markTestSkipped('needs SQLite, whose index tells "SE-" from "se-"');
        }
        $migration = require database_path('migrations/2026_11_30_000002_unique_users_roll_number.php');
        $this->assertSame([], $migration->duplicates());

        // older rows, saved before roll numbers were normalized
        $a = User::factory()->role('student')->create(['roll_number' => 'SE-9244330']);
        $b = User::factory()->role('student')->create(['roll_number' => ' se-9244330']);
        User::factory()->role('student')->create(['roll_number' => 'se-1111111']);
        $this->assertSame(['se-9244330' => "{$a->id},{$b->id}"], $migration->duplicates());

        $this->expectExceptionMessage("more than one account has se-9244330 (user ids {$a->id},{$b->id})");
        $migration->up();   // stops before touching the table
    }

    public function test_the_roll_number_migration_clears_blank_roll_numbers_first(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            // MySQL commits on ALTER TABLE, which would leave these rows behind for the next tests
            $this->markTestSkipped('needs SQLite, whose schema changes roll back with the test');
        }
        $migration = require database_path('migrations/2026_11_30_000002_unique_users_roll_number.php');
        $migration->down();   // older data, from before the index

        $a = User::factory()->role('student')->create(['roll_number' => '']);
        $b = User::factory()->role('student')->create(['roll_number' => '  ']);
        $c = User::factory()->role('student')->create(['roll_number' => 'se-1111111']);

        $migration->up();   // two blank ones are not a duplicate: no exception

        $this->assertNull($a->fresh()->roll_number);
        $this->assertNull($b->fresh()->roll_number);
        $this->assertSame('se-1111111', $c->fresh()->roll_number);
        $this->expectException(UniqueConstraintViolationException::class);   // and the index is back
        User::factory()->role('student')->create(['roll_number' => 'se-1111111']);
    }

    public function test_the_database_allows_one_account_per_roll_number(): void
    {
        // what stops two verifies that both passed the check a moment apart
        User::factory()->role('student')->create(['roll_number' => 'se-9244330']);
        User::factory()->role('student')->count(2)->create(['roll_number' => null]);   // NULLs don't clash

        $this->expectException(UniqueConstraintViolationException::class);
        User::factory()->role('student')->create(['roll_number' => 'se-9244330']);
    }

    public function test_a_roll_number_taken_between_signup_and_code_gets_409(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(202);
        User::factory()->role('student')->create(['roll_number' => 'se-9244330']);

        $this->verify(self::STUDENT)->assertStatus(409);
        $this->assertSame(0, User::where('email', self::STUDENT)->count());
    }

    public function test_one_address_is_limited_across_the_code_endpoints(): void
    {
        config(['timetable.signup.per_address_per_minute' => 10]);   // the shipped 120, made small
        for ($i = 0; $i < 10; $i++) {
            $this->postJson('/api/auth/forgot-password', ['identifier' => "someone$i"])->assertStatus(202);
        }
        $res = $this->postJson('/api/auth/reset-password', ['identifier' => 'x', 'code' => '123456', 'new_password' => self::PASSWORD])
            ->assertStatus(429)->assertExactJson(['detail' => 'Too Many Attempts.']);   // {"detail"}, which the pages show
        $this->assertGreaterThan(0, (int) $res->headers->get('Retry-After'));
        $this->getJson('/api/auth/signup-options')->assertOk();   // the dropdowns are not limited
    }

    public function test_the_per_address_limit_covers_all_five_code_endpoints(): void
    {
        $this->assertSame(120, (require config_path('timetable.php'))['signup']['per_address_per_minute']);
        config(['timetable.signup.per_address_per_minute' => 10]);
        $calls = [
            ['/api/auth/signup', $this->studentBody()],
            ['/api/auth/verify-email', ['email' => self::STUDENT, 'code' => '000000']],
            ['/api/auth/resend-code', ['email' => self::STUDENT]],
            ['/api/auth/forgot-password', ['identifier' => 'nobody']],
            ['/api/auth/reset-password', ['identifier' => 'nobody', 'code' => '000000', 'new_password' => self::PASSWORD]],
        ];
        // 2 x 5 = the 10 allowed. Each answers what it answers (a second signup within
        // a minute is the endpoint's own 429 "wait a minute"), but none is the shared limit.
        foreach ([1, 2] as $round) {
            foreach ($calls as [$url, $body]) {
                $this->assertNotSame('Too Many Attempts.', $this->postJson($url, $body)->json('detail'), "$url (round $round)");
            }
        }
        foreach ($calls as [$url, $body]) {   // the 11th request, whichever endpoint, is over the shared limit
            $this->postJson($url, $body)->assertStatus(429)->assertExactJson(['detail' => 'Too Many Attempts.'])
                ->assertHeader('Retry-After');
        }
        $this->getJson('/api/auth/signup-options')->assertOk();
    }

    /** Set on Render but left empty, or 0, or junk: 120, never a limit of 0 that refuses everyone (review of #128). */
    public function test_an_empty_per_address_setting_falls_back_to_120(): void
    {
        $limitWith = function (string $value): int {
            putenv("SIGNUP_PER_ADDRESS_PER_MINUTE=$value");
            $_ENV['SIGNUP_PER_ADDRESS_PER_MINUTE'] = $_SERVER['SIGNUP_PER_ADDRESS_PER_MINUTE'] = $value;
            try {
                return (require config_path('timetable.php'))['signup']['per_address_per_minute'];
            } finally {
                putenv('SIGNUP_PER_ADDRESS_PER_MINUTE');
                unset($_ENV['SIGNUP_PER_ADDRESS_PER_MINUTE'], $_SERVER['SIGNUP_PER_ADDRESS_PER_MINUTE']);
            }
        };

        $values = ['', '0', 'abc', '-5', '-1', '1', '200'];   // only a whole number above 0 counts (review of #128)
        $this->assertSame(['' => 120, '0' => 120, 'abc' => 120, '-5' => 120, '-1' => 120, '1' => 1, '200' => 200],
            array_combine($values, array_map($limitWith, $values)));
    }

    public function test_cors_exposes_retry_after(): void
    {
        $this->assertContains('Retry-After', config('cors.exposed_headers'));   // the pages read it cross-origin
    }

    // ------------------------------------------------------------ a code replaced while it is checked (review of #128)

    /**
     * Issues a new code for $email the moment check() has read the old one, as a
     * resend landing between check() and the transaction that uses the code would.
     * Returns a function that gives the new code.
     */
    private function newCodeRightAfterTheOldOneIsRead(string $email, string $purpose): \Closure
    {
        $fired = false;
        $newCode = null;
        EmailCode::retrieved(function (EmailCode $row) use (&$fired, &$newCode, $email, $purpose) {
            if ($fired || $row->email !== $email || $row->purpose !== $purpose) {
                return;
            }
            $fired = true;
            $newCode = DB::transaction(fn () => EmailCodes::issue($email, $purpose));
        });

        return function () use (&$newCode) {
            $this->assertNotNull($newCode, 'the resend never ran');

            return $newCode;
        };
    }

    public function test_signup_code_replaced_while_checked_is_not_used_and_the_new_one_works(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody())->assertStatus(202);
        $old = $this->lastCode(self::STUDENT);
        $newCode = $this->newCodeRightAfterTheOldOneIsRead(self::STUDENT, 'signup');

        $this->verify(self::STUDENT, $old)->assertStatus(400)->assertExactJson(['detail' => EmailCodes::WRONG_CODE]);
        $this->assertSame(0, User::where('email', self::STUDENT)->count());   // rolled back: no account
        $this->assertSame(1, PendingSignup::count());                          // the signup is still open

        $this->verify(self::STUDENT, $newCode())->assertOk()->assertJsonPath('user.role', 'student');
        $this->assertSame(0, EmailCode::count());
    }

    public function test_reset_code_replaced_while_checked_changes_nothing_and_the_new_one_works(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody());
        $this->verify(self::STUDENT)->assertOk();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202);
        $old = $this->lastCode(self::STUDENT);
        $newCode = $this->newCodeRightAfterTheOldOneIsRead(self::STUDENT, 'reset');
        $reset = fn (string $code, string $pw) => $this->postJson('/api/auth/reset-password',
            ['identifier' => self::STUDENT, 'code' => $code, 'new_password' => $pw]);

        $reset($old, 'new-password-1')->assertStatus(400)->assertExactJson(['detail' => EmailCodes::WRONG_CODE]);
        $this->login(self::STUDENT)->assertOk();                         // rolled back: the old password still works
        $this->login(self::STUDENT, 'new-password-1')->assertUnauthorized();

        $reset($newCode(), 'new-password-2')->assertOk();
        $this->login(self::STUDENT, 'new-password-2')->assertOk();
    }

    public function test_two_resends_at_once_get_429_not_500(): void
    {
        $this->postJson('/api/auth/signup', $this->studentBody());
        // No code row (nothing to lock), so this resend inserts one; the other resend's
        // insert lands first, as in test_two_first_signups_at_once_get_409_not_500.
        DB::table('email_codes')->delete();
        EmailCode::creating(function (EmailCode $code) {
            DB::table('email_codes')->insert([...$code->getAttributes(), 'code_hash' => str_repeat('0', 64)]);
        });

        $this->postJson('/api/auth/resend-code', ['email' => self::STUDENT])->assertStatus(429)
            ->assertExactJson(['detail' => EmailCodes::WAIT_A_MINUTE]);
    }

    public function test_expired_code_is_refused(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $code = $this->lastCode(self::STAFF);
        $this->makeOlder(EmailCode::class, 11 * 60, self::STAFF);

        $this->verify(self::STAFF, $code)->assertStatus(400);
    }

    public function test_expired_signup_must_start_again(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $code = $this->lastCode(self::STAFF);
        $this->makeOlder(PendingSignup::class, 11 * 60, self::STAFF);

        $res = $this->verify(self::STAFF, $code)->assertStatus(400);
        $this->assertStringContainsString('Start again', $res->json('detail'));
    }

    public function test_verify_without_a_signup_is_refused(): void
    {
        $this->postJson('/api/auth/verify-email', ['email' => self::STAFF, 'code' => '123456'])->assertStatus(400);
    }

    public function test_resend_waits_a_minute_and_replaces_the_old_code(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody());
        $old = $this->lastCode(self::STAFF);

        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(429)
            ->assertExactJson(['detail' => 'Please wait a minute before asking for a new code.']);
        $this->makeOlder(EmailCode::class, 61, self::STAFF);
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(202);
        $new = $this->lastCode(self::STAFF);
        if ($new !== $old) {   // 1 in a million they match
            $this->verify(self::STAFF, $old)->assertStatus(400);
        }
        $this->verify(self::STAFF, $new)->assertOk();
    }

    public function test_resend_without_a_signup_is_refused(): void
    {
        $this->postJson('/api/auth/resend-code', ['email' => self::STAFF])->assertStatus(400);
    }

    public function test_signup_again_within_a_minute_is_refused(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(202);
        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(429);   // can't flood an inbox

        $this->assertCount(1, $this->outbox);
    }

    public function test_signup_again_later_replaces_the_unfinished_one(): void
    {
        $this->postJson('/api/auth/signup', $this->staffBody(['name' => 'First']));
        $this->makeOlder(EmailCode::class, 61, self::STAFF);
        $this->postJson('/api/auth/signup', $this->staffBody(['name' => 'Second']))->assertStatus(202);

        $this->assertSame('Second', $this->verify(self::STAFF)->json('user.name'));
        $this->assertSame(0, PendingSignup::count());
    }

    public function test_if_the_email_cannot_be_sent_nothing_is_saved(): void
    {
        $this->mailFails = true;

        $this->postJson('/api/auth/signup', $this->staffBody())->assertStatus(503)
            ->assertExactJson(['detail' => "We couldn't send the email right now. Try again in a minute."]);
        $this->assertSame([0, 0], [PendingSignup::count(), EmailCode::count()]);
    }

    // ------------------------------------------------------------ forgot password

    public function test_forgot_password_gives_the_same_answer_for_everyone(): void
    {
        $this->member();
        User::factory()->role('student')->create(['identifier' => 'se-111111']);   // roster account: no email

        foreach (['numl-f24-26789', 'nobody-here', 'se-111111'] as $who) {   // known, unknown, no email
            $this->postJson('/api/auth/forgot-password', ['identifier' => $who])->assertStatus(202)
                ->assertExactJson(['detail' => 'If that account exists, we sent a code to its email.']);
        }
        $this->assertSame([self::STUDENT], array_column($this->outbox, 'to'));   // only the real account got an email
    }

    public function test_reset_password_changes_it_and_logs_out_old_tokens(): void
    {
        $token = $this->member();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT]);
        $code = $this->lastCode(self::STUDENT);

        $this->postJson('/api/auth/reset-password', ['identifier' => 'numl-f24-26789', 'code' => $code, 'new_password' => 'brand-new-pass'])
            ->assertOk()->assertExactJson(['detail' => 'Password changed. You can log in now.']);

        $this->login(self::STUDENT)->assertUnauthorized();                     // old password
        $this->login(self::STUDENT, 'brand-new-pass')->assertOk();             // new password
        $this->withToken($token)->getJson('/api/auth/me')->assertUnauthorized();   // signed out everywhere
        // the code is single use
        $this->postJson('/api/auth/reset-password', ['identifier' => self::STUDENT, 'code' => $code, 'new_password' => 'another-pass1'])
            ->assertStatus(400);
    }

    public function test_an_admins_new_password_needs_12_characters(): void
    {
        User::factory()->role('admin')->create(['identifier' => 'boss@gmail.com', 'email' => 'boss@gmail.com']);
        $this->postJson('/api/auth/forgot-password', ['identifier' => 'boss@gmail.com'])->assertStatus(202);
        $code = $this->lastCode('boss@gmail.com');
        $body = ['identifier' => 'boss@gmail.com', 'code' => $code];

        $this->postJson('/api/auth/reset-password', [...$body, 'new_password' => 'eleven-char'])   // 11: fine for anyone else
            ->assertStatus(422)->assertExactJson(['detail' => 'An admin password needs at least 12 characters.']);
        $this->postJson('/api/auth/reset-password', [...$body, 'new_password' => 'twelve-chars'])   // the code still works
            ->assertOk();
        $this->login('boss@gmail.com', 'twelve-chars')->assertOk();
    }

    public function test_reset_with_a_wrong_code_or_unknown_account_is_refused(): void
    {
        $this->member();
        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT]);
        $good = $this->lastCode(self::STUDENT);
        $bad = $good !== '000000' ? '000000' : '111111';
        $body = ['identifier' => self::STUDENT, 'code' => $bad, 'new_password' => 'brand-new-pass'];

        $this->postJson('/api/auth/reset-password', $body)->assertStatus(400);
        $this->postJson('/api/auth/reset-password', [...$body, 'identifier' => 'nobody', 'code' => $good])->assertStatus(400)
            ->assertExactJson(['detail' => 'The code is wrong or has expired. Ask for a new one.']);
        $this->login(self::STUDENT)->assertOk();   // password unchanged
    }

    public function test_forgot_password_sends_at_most_one_code_a_minute(): void
    {
        $this->member();

        for ($i = 0; $i < 3; $i++) {
            $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202);
        }
        $this->assertCount(1, $this->outbox);
    }

    public function test_forgot_password_twice_in_a_minute_answers_the_same_for_everyone(): void
    {
        $this->member();
        User::factory()->role('student')->create(['identifier' => 'se-111111', 'email' => null]);

        foreach (['numl-f24-26789', 'nobody-here', 'se-111111'] as $who) {   // with email, unknown, no email
            for ($i = 0; $i < 2; $i++) {   // the second is inside the one-a-minute limit
                $this->postJson('/api/auth/forgot-password', ['identifier' => $who])->assertStatus(202)
                    ->assertExactJson(['detail' => 'If that account exists, we sent a code to its email.']);
            }
        }
        $this->assertSame([self::STUDENT], array_column($this->outbox, 'to'));
    }

    public function test_forgot_password_still_answers_202_if_the_email_fails(): void
    {
        $this->member();
        $this->mailFails = true;

        $this->postJson('/api/auth/forgot-password', ['identifier' => self::STUDENT])->assertStatus(202);
        $this->assertSame(0, EmailCode::count());   // no code saved that nobody received
    }

    // ------------------------------------------------------------ the email sender

    public function test_brevo_sender_posts_to_the_api(): void
    {
        config(['timetable.email' => ['provider' => 'brevo', 'brevo_api_key' => 'key-123', 'from' => 'team@example.com', 'from_name' => 'NUML Timetable']]);
        Http::fake([EmailSender::BREVO_URL => Http::response(['messageId' => 'x'], 201)]);

        (new EmailSender)->send(self::STAFF, 'Subject', 'Body 123456');

        Http::assertSent(fn ($req) => $req->url() === EmailSender::BREVO_URL && $req->header('api-key') === ['key-123']
            && $req['to'] === [['email' => self::STAFF]] && $req['sender']['email'] === 'team@example.com'
            && $req['textContent'] === 'Body 123456');
    }

    public function test_brevo_errors_become_email_errors(): void
    {
        config(['timetable.email' => ['provider' => 'brevo', 'brevo_api_key' => null, 'from' => null, 'from_name' => 'x']]);
        try {
            (new EmailSender)->send(self::STAFF, 's', 't');   // not configured
            $this->fail('no EmailException');
        } catch (EmailException) {
        }

        config(['timetable.email.brevo_api_key' => 'key-123', 'timetable.email.from' => 'team@example.com']);
        Http::fake([EmailSender::BREVO_URL => Http::response(['message' => 'sender not verified'], 400)]);
        $this->expectException(EmailException::class);   // refused by Brevo
        (new EmailSender)->send(self::STAFF, 's', 't');
    }

    public function test_console_provider_only_logs(): void
    {
        config(['timetable.email.provider' => 'console']);
        Http::fake();

        (new EmailSender)->send(self::STAFF, 's', 'code 123456');
        Http::assertNothingSent();
    }

    // ------------------------------------------------------------ helpers

    private function studentBody(array $changes = []): array
    {
        return [...['email' => self::STUDENT, 'name' => 'Sara Ahmed', 'department_id' => $this->se->id, 'section_id' => $this->sec->id,
            'roll_number' => 'SE-9244330', 'password' => self::PASSWORD], ...$changes];
    }

    private function staffBody(array $changes = []): array
    {
        return [...['email' => self::STAFF, 'name' => 'Ali Khan', 'department_id' => $this->se->id, 'password' => self::PASSWORD], ...$changes];
    }

    private function lastCode(string $to): string
    {
        $mails = array_values(array_filter($this->outbox, fn ($m) => $m['to'] === $to));
        $this->assertNotEmpty($mails, "no email was sent to $to");
        preg_match('/\b(\d{6})\b/', end($mails)['text'], $m);

        return $m[1];
    }

    private function verify(string $email, ?string $code = null): TestResponse
    {
        return $this->postJson('/api/auth/verify-email', ['email' => $email, 'code' => $code ?? $this->lastCode($email)]);
    }

    private function login(string $identifier, string $password = self::PASSWORD): TestResponse
    {
        return $this->postJson('/api/auth/login', ['identifier' => $identifier, 'password' => $password]);
    }

    /** Moves a row's timestamps into the past, instead of waiting in the test. */
    private function makeOlder(string $model, int $seconds, string $email): void
    {
        $row = $model::where('email', $email)->sole();
        foreach (['sent_at', 'expires_at', 'created_at'] as $col) {
            if ($row->{$col} !== null && in_array($col, $row->getFillable(), true)) {
                $row->{$col} = $row->{$col}->copy()->subSeconds($seconds);
            }
        }
        $row->save();
    }

    /** A signed-up student; returns their token. */
    private function member(): string
    {
        $this->postJson('/api/auth/signup', $this->studentBody());
        $token = $this->verify(self::STUDENT)->json('token');
        $this->outbox = [];

        return $token;
    }
}
