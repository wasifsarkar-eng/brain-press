# Brain Press company control

This folder is a small PHP + MySQL service you host on your own cPanel (for
example your Hostinger account). It does two things:

1. **Approval gate.** Every Brain Press install must register here and be
   approved by you before it can pull, push, restore, delete, or log in as
   admin on any cPanel site. A computer you have not approved — or one you
   block — cannot touch cPanel, even if it has the passwords saved in the app.
2. **Activity log.** Every cPanel action is reported here with who ran it,
   when, from which computer, and from which public IP, so misuse shows up in
   your dashboard.

It is transparent, not covert: the app shows employees, in Settings, that it is
managed by your company and what its approval status is. Tell your team in
writing that the tool is company-owned and its use is logged — that is what
makes this both fair and legally sound.

> **The real lock is on cPanel itself.** Anyone who knows a cPanel password or
> has an SSH key can bypass any app. Keep setting accounts up yourself, give
> each person their own SSH key so you can revoke one without changing the
> rest, and ask your host to allow SSH only from your office IP if you can.

## Setup (about 15 minutes, once)

1. **Make a database.** In cPanel → *MySQL Databases*, create a database and a
   user, and add the user to the database with all privileges. Note the
   database name, user, and password.
2. **Upload this folder.** Put the four PHP files, plus `.htaccess`, into a
   folder under your `public_html`, e.g. `public_html/brainpress/`.
3. **Create `config.php`.** Copy `config.example.php` to `config.php` and fill
   in:
   - the database details from step 1
   - a long random `enrollment_key` (any 40+ random characters)
   - a `dashboard_password_hash`. Generate it once — on the server's *Terminal*
     in cPanel, or any PHP prompt:
     ```
     php -r "echo password_hash('the-password-you-want', PASSWORD_DEFAULT), PHP_EOL;"
     ```
     Paste the output as `dashboard_password_hash`.
4. **Open the dashboard.** Visit `https://yourdomain.com/brainpress/dashboard.php`
   and sign in with that password. The tables are created automatically on the
   first visit. It should load with no computers yet.
5. **Point the app at it.** In the Brain Press project, copy
   `control.config.example.json` to `control.config.json` and set:
   - `url` to `https://yourdomain.com/brainpress/api.php`
   - `enrollmentKey` to the exact same key as in `config.php`
   Then build the installer (`npm run dist:win`) and give that build to your
   employees. (A build **without** `control.config.json` is unmanaged — keep
   that for your own development only.)

## Day to day

- When someone installs the app, it appears in the dashboard. If you set
  `auto_approve` to false it waits as **pending** until you click **Approve**;
  otherwise it can work at once and you can **Block** it. A new install at home
  shows up here the moment it runs.
- Click a computer to open **its own page**: how many actions and errors it has
  run, a chart of the last fortnight, its cPanel accounts and sites, and its
  full activity. Both pages filter by action, result and free text, and
  **Download CSV** saves whatever the filters show.
- To cut off a computer, **Block** it. It stops on its very next cPanel action,
  and within about a minute even if it is sitting idle. **Approve** puts it
  back just as quickly.
- **Remove** takes an old or wiped machine off the list. If that same computer
  runs Brain Press again it appears fresh, ready to approve.

## When the dashboard cannot be reached

Some networks block a domain, and a host can block an IP that retries too often.
Three settings in `control.config.json` help:

- **`fallbackUrls`** — spare addresses for the same dashboard, tried in turn
  when the first does not answer. Point them at the same database (a second
  domain, or a Cloudflare-fronted hostname). The app keeps using whichever
  answered, and Settings shows when it is on a spare.
- **`proxy`** — leave empty to use whatever proxy Windows is set to use, which
  suits most offices. Set it (`http://proxy.company.com:8080`) only for a
  network that needs a proxy Windows does not know about.
- **`offlineGraceMinutes`** — how long an approved computer may keep working
  while the dashboard is unreachable (default 15). Longer is kinder during an
  outage; shorter makes a block harder to dodge by going offline.

Putting the dashboard behind Cloudflare is worth doing anyway: your host then
sees Cloudflare rather than each office IP, so an IP block is far less likely.

## Notes & limits

- All times are stored and shown in UTC.
- The app keeps audit events locally and resends them until the dashboard
  confirms, so a dropped connection does not lose a record. A computer kept
  fully offline cannot run cPanel actions for long, because approval must be
  re-confirmed within the grace window (15 minutes by default).
- While the dashboard is unreachable the app says so plainly, rather than
  claiming the computer is waiting for approval, and it slows its retries
  (1, 2, 4 … up to 10 minutes) so your host does not see a flood of requests.
- The device signs each request with a secret shared only at enrollment, so one
  computer cannot report as another. Keep `config.php` unreadable (the included
  `.htaccess` denies direct web access; serving PHP as source would expose it,
  so confirm `dashboard.php` runs rather than downloads).
- This gate is enforced in the app. Because Brain Press is open source, treat it
  as a strong deterrent and a complete audit trail for your own staff, not as a
  defence against a determined attacker who rebuilds the app — for that, the
  cPanel-side controls above are what matter.
