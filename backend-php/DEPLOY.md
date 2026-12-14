# Deploying the PHP backend to Render (staging)

> **In the numl-timetable repository:** read the root README's "Deploying it"
> first. Use a new database, skip the Supabase uploads section and
> `software:defaults` (no Archive here), and ignore the FastAPI notes below.

The FastAPI service keeps running untouched. This creates a **second** Render
service and a **separate, empty** database, so the two backends can be
compared on day 8. Nothing here changes the live site: the frontend still
points at FastAPI until cutover.

## 1. A new empty database on Aiven

Use the same Aiven MySQL service as FastAPI, but a new database inside it:

1. Aiven console → your MySQL service → **Databases** → **Create database** → name it `timetable_php`.
2. On the service **Overview**, copy the **Service URI**. It ends in
   `/defaultdb?ssl-mode=REQUIRED`. Change `defaultdb` to `timetable_php`:

   ```
   mysql://avnadmin:PASSWORD@HOST:PORT/timetable_php?ssl-mode=REQUIRED
   ```

3. Download the **CA certificate** from the same page (`ca.pem`).

Never point PHP staging at `defaultdb`: Laravel's migrations would create
their tables next to FastAPI's. The container checks this on every start: if
the database has FastAPI's `alembic_version` table, it stops with "This is
FastAPI's database" before migrating anything.

## 2. The Render service

Render dashboard → **New** → **Web Service** → this repository, then:

| Setting | Value |
|---|---|
| Name | `timetable-php-staging` (the URL becomes `https://timetable-php-staging.onrender.com`) |
| Branch | `main` |
| Language | **Docker** |
| Root Directory | `backend-php` |
| Dockerfile Path | `./Dockerfile` |
| Instance type | Free |
| Health Check Path (Advanced) | `/api/health` |

There's no build or start command to type: the Dockerfile has both. On every
deploy, the container runs `php artisan migrate:deploy` (like `alembic
upgrade head`, see `routes/console.php`), then starts Apache. It holds a MySQL
lock while migrating, so if the service ever runs more than one instance, the
containers take turns instead of running the same migration twice.

## 3. Environment

In the service's **Environment** tab:

| Key | Value |
|---|---|
| `APP_KEY` | run `php artisan key:generate --show` on your laptop and paste the output (`base64:...`) |
| `DB_CONNECTION` | `mysql` |
| `DB_URL` | the URI from step 1, with `timetable_php` |
| `DB_SSL_CA` | `/etc/secrets/ca.pem` (see below) |
| `JWT_SECRET_KEY` | a new random value, **at least 32 characters**: `php -r "echo bin2hex(random_bytes(32));"`. Don't reuse FastAPI's |
| `CORS_ORIGINS` | the Netlify address, plus `http://localhost:5500,http://127.0.0.1:5500` for local testing |
| `CORS_ORIGIN_PATTERNS` | optional, for deploy previews: `#^https://deploy-preview-\d+--numl-archive\.netlify\.app$#`, no quotes here (several: separate them with spaces) |
| `EMAIL_PROVIDER` | `console` on staging (signup and reset codes appear in the Render log). For real emails: `brevo`, plus `BREVO_API_KEY` (Brevo → SMTP & API → API Keys; only here, never in GitHub or chat), `EMAIL_FROM` (a sender verified in Brevo → Senders) and `EMAIL_FROM_NAME`. Test with a real `@numls.edu.pk` (student) and `@numl.edu.pk` (staff) inbox: university mail may put it in spam |

**Secret file:** Environment → **Secret Files** → add `ca.pem` with the
certificate's contents. Render puts it at `/etc/secrets/ca.pem`, and
`DB_SSL_CA` makes the connection verify Aiven's certificate.

**Teacher signup (cutover order).** Teacher signup is open by default: a
`@numl.edu.pk` email makes a teacher at once, but only a coordinator or an admin
can link a new teacher account to its teacher record. So before teachers are told
to sign up, each department's coordinator account must exist (made by an admin,
`PUT /api/admin/users/{id}` `{role: "coordinator"}` after #136), or the new teachers
wait unlinked. Until then add `SIGNUP_STAFF_DOMAINS` with an **empty** value, which
closes teacher signup; to open it, **delete the variable** (an empty one still
counts as set and keeps it closed).

**Who does it:** the admin who deploys this to production adds the empty
`SIGNUP_STAFF_DOMAINS` on Render **before** the deploy (the new default opens
teacher signup the moment it goes live), and deletes it once every department's
coordinator exists.

`APP_ENV=production` and `APP_DEBUG=false` are already set in the image.
Leave them alone: with debug on, errors show file paths to anyone.

## 4. Check it

After the first deploy (a few minutes; the log ends with Apache starting):

- `https://<service>.onrender.com/api/health` → `{"status":"ok"}`
- `https://<service>.onrender.com/docs` → the API docs page
- `https://<service>.onrender.com/api/auth/me` → `401 {"detail":"Not authenticated"}`
- The deploy log shows the migrations running against `timetable_php` (or
  "Nothing to migrate" on later deploys).

**Check that the connection is encrypted and verified** (CI only tests
SQLite and a local MySQL, so this has to be done once on staging). With the
same three `$env:` lines as below, in PowerShell from `backend-php/`:

```
php artisan tinker --execute="dump(DB::scalar('SELECT VARIABLE_VALUE FROM performance_schema.session_status WHERE VARIABLE_NAME = ?', ['Ssl_cipher']), DB::scalar('SELECT DATABASE()'));"
```

(Not `SHOW SESSION STATUS LIKE ?`: MySQL refuses a `?` placeholder in a
`SHOW` statement with a 1064 syntax error.) If the path to `ca.pem` has
spaces, keep it in the quotes: `$env:DB_SSL_CA="D:\My Files\ca (1).pem"`.

`Ssl_cipher` must have a value (for example `TLS_AES_256_GCM_SHA384`), and the
database must be `timetable_php`. An empty cipher means TLS is off: check
`DB_SSL_CA`. A wrong or missing `ca.pem` fails right away with a certificate
or "DB_SSL_CA file not found" error instead of connecting unverified.

## Demo data

The database starts empty. Load the demo accounts and timetable **from your
laptop against the staging database** (free Render services have no Shell tab).
In PowerShell, from `backend-php/`:

**Wait for the Timetable's coordinator pages before seeding.** The seed makes a
coordinator (`crd-100302`), and until the frontend that knows that role (#139) is
live, that account would see "has no timetable page" after logging in. Deploys
never seed by themselves (`docker/start.sh` only migrates), so run this only
after #139 is merged and on Netlify.

```
$env:DB_CONNECTION="mysql"; $env:DB_URL="<the timetable_php URI>"; $env:DB_SSL_CA="<path to ca.pem>"
$env:SEED_PASSWORD="<8+ characters, shared with the team privately>"
php artisan demo:seed
```

It prints the 8 demo accounts (admin, HOD, coordinator, 2 teachers, 3 students); all but the
last student log in with `SEED_PASSWORD`. Running it again adds nothing. Before
each demo, `php artisan demo:seed --reset` puts it back to the start: it
**deletes every swap request, makeup class and notification**, reloads the demo
timetable and resets the demo passwords. Demo databases only. Both commands
refuse FastAPI's database.

Then import the real timetable on the website (admin → import) or with
`POST /api/timetable/import`, `dry_run=true` first. The rooms the import creates
have no capacity yet; set it (`PUT /api/rooms/{id}`), or makeup won't offer them.

**Once the real timetable and real accounts are in**, take the demo out with
`php artisan demo:remove` (same terminal settings). It shows the database and
asks first, then deletes the demo accounts, their made-up teacher records
(Dr. Ahmed Raza, Ms. Sara Khan, Mr. Kamran Shah's account, ...), the demo
sections with their classes, swaps and makeups, and the demo courses and rooms
nothing real uses. Real data stays: a demo course a real class or upload uses,
and a demo account that uploaded or decided something (it is switched off
instead). The demo admin stays while it is the only admin. Students who signed
up into a demo section choose their real one on My Timetable afterwards.

The Archive's software page reads its list from the database: `demo:seed` adds the
60 starting tools, and a database without demo data gets them with
`php artisan software:defaults` (once; it only adds tools whose name is missing,
so it never undoes an admin's edits). After that, admins keep the list.
**Don't run either command on production once admins have started removing
tools:** each brings back every starting tool whose name is missing, including
the ones an admin deleted on purpose. (`demo:seed` is for staging and demos only.)

At cutover every existing room is **shared** (no department), so no HOD or
coordinator can edit one (403, "ask an admin") until an admin gives each room
its department (`PUT /api/rooms/{id}` `{department_id}`, or the Rooms tab on My
Department). Do that before telling departments to manage their rooms.

Close that terminal afterwards, so the next command doesn't hit staging by accident.

## Admin accounts (the 5 of us)

There is no admin signup page. Each admin makes their own account, in the same
kind of terminal as above (pointed at the right database):

```
php artisan admin:create you@gmail.com "Your Name"
```

Use a **personal** email: NUML emails are refused, they are for student
accounts. It asks you to type the email again (a typo would send your reset
codes to a stranger), then shows the database (driver / host / name) and asks
**"Write to this database?"**: check it before answering yes. The password is
asked twice at a hidden prompt and only its hash is saved; never put it in a
command, a seeder or git. Admin passwords need **12 characters** at least (8 for
everyone else). Run it on staging now, and again on production after the
cutover (the databases are separate).

Each of you needs that database's `DB_URL` on your own laptop. Pass it in
person or through a password manager, never in a group chat or an email.
It can't run on the server instead: free Render services have no Shell tab, and
a one-off job needs a paid plan.

**On Windows, use PowerShell, cmd or Windows Terminal.** The hidden prompt runs
Symfony's `hiddeninput.exe`, which needs a real console. In Git Bash (mintty) it
reads nothing, so the empty password is refused and nothing is saved; the
password is never shown either way. From Git Bash, `winpty php artisan ...` works.

**When your admin exists, take `DB_URL` out of your `.env` again** (comment the
line out, as the top of `.env` shows), so no later `artisan` command on your
laptop touches that database. **After the fifth admin is made on production,
rotate the production database password** (Aiven → the service → Users →
Reset password), then update `DB_URL` on Render; the five laptop copies stop
working. The same for staging once its five admins exist.

**Rotation has an owner and a deadline** (review of #132): **Sajawal Aslam**
rotates both passwords, staging and production, on the day the fifth admin is
made on that database, and in any case **before the production cutover**, and
ticks the "DB password rotated" row below. Rotation happens on that date even if
someone hasn't made their admin yet: the owner then runs `php artisan
admin:create` for them with their personal email and a temporary password, and
they set their own with **Forgot password** (the code goes to their email). The
`DB_URL` is never sent to them again after rotation.

Then log in once as admin and open **Review uploads** (`?status=pending`): an
upload made before your account existed has no notification for you.

| Admin | Staging | Production |
|---|---|---|
| 1 | [ ] | [ ] |
| 2 | [ ] | [ ] |
| 3 | [ ] | [ ] |
| 4 | [ ] | [ ] |
| 5 | [ ] | [ ] |
| DB password rotated (Sajawal Aslam, by cutover) | [ ] | [ ] |

A forgotten admin password:

1. **"Forgot password?"** on the admin login page; the code goes to that
   personal email.
2. If the email doesn't arrive (forgot-password answers the same even when
   sending fails), from a terminal pointed at that database:

   ```
   php artisan admin:reset-password you@gmail.com
   ```

   Same checks and hidden prompt; that admin's older sessions are logged out,
   and an unused Forgot-password code for that email stops working.

Another admin can't set it through the website: `PUT /api/admin/users/{id}`
refuses a password for an admin or for any account with an email.

Both commands write one line to the log **of the laptop they ran on**
(`storage/logs/laravel.log`: who, never the password), not to the server's log.
A database audit table that records them on the server is tracked in its own issue.

**An admin locked out by the login limit** (someone sending wrong passwords for
that email from 3 or more addresses keeps the 30-a-minute per-account limit
full): `admin:reset-password` does not help, because the limit counts tries,
not passwords. The counters are in the container's file cache, so **restarting
the service on Render** (Manual Deploy → Restart) clears them; the other admins
were never affected. See the contract's known trade-offs.

## Notes

- Render's free disk is wiped on every restart, so uploads go to Supabase
  Storage (next section).
- The free service sleeps after 15 minutes without requests; the first one
  after that takes about a minute.
- Logs: Render → **Logs**. Laravel writes to the log stream (`LOG_CHANNEL=stderr`).
- Every push to `main` that touches `backend-php/` redeploys (Render's auto-deploy).
- **Before the first deploy with the NUML grading scale (#145), on staging and
  again on production** (the migration runs on each), back up
  `grade_records` (Aiven → the database → Backups, or
  `mysqldump ... timetable_php grade_records`): its migration moves old A-, B-
  and C- grades to B+, C+ and D+ and can't be undone.
- File size limits, from the outside in: Cloudflare takes requests up to 100 MB
  (free plan); Apache's default `LimitRequestBody` is 1 GB; PHP takes
  `upload_max_filesize=25M` and `post_max_size=26M` (the `Dockerfile`); then each
  endpoint has its own, smaller one (imports 10 MB, exam papers and lecture
  slides as in the contract). Raise the `Dockerfile` values first if an endpoint
  ever needs more than 25 MB. A file over PHP's limit never reaches Laravel, so
  the answer is a plain 413 or an empty-file 400 instead of the endpoint's message.

## Uploads: Supabase Storage

Exam papers and lecture materials are files. Render's disk is wiped on every
redeploy, so on Render they go to Supabase Storage through its S3 endpoint.
The database keeps only the file's path.

1. **supabase.com**: sign in, then **New project** (the free plan is enough;
   pick a region near Pakistan, e.g. Mumbai `ap-south-1`). An existing
   project works too.
2. **Storage → New bucket**: name `uploads`, **Public bucket OFF**. Downloads
   go through the API, which checks the login; nobody gets a direct link.
3. **Project Settings → Storage → S3 Connection**: note the **Endpoint**
   (`https://<project-ref>.storage.supabase.co/storage/v1/s3`) and the
   **Region**. Under **S3 Access Keys**, **New access key**: copy the
   Access key ID and the Secret access key (the secret is shown only once).
4. **Render → the PHP service → Environment**, add:

   | Key | Value |
   |---|---|
   | `UPLOAD_DISK` | `s3` |
   | `AWS_ACCESS_KEY_ID` | the access key ID |
   | `AWS_SECRET_ACCESS_KEY` | the secret access key |
   | `AWS_DEFAULT_REGION` | the region from step 3 |
   | `AWS_BUCKET` | `uploads` |
   | `AWS_ENDPOINT` | the endpoint from step 3 |
   | `AWS_USE_PATH_STYLE_ENDPOINT` | `true` |

   Save, rebuild and deploy.
5. **Check it.** On your laptop, put the same values in `backend-php/.env` and
   run `php artisan uploads:check`. It writes, reads and deletes a test file
   and prints `Uploads work on this disk.`, or the storage service's own error
   (wrong key, wrong endpoint, missing bucket). Then upload a paper on
   staging, redeploy (**Manual Deploy**), and download it again: it is still
   there.

Files uploaded before the switch were on Render's disk and are already gone;
their download answers `404 File is missing on the server`. Delete those rows
and upload again.
