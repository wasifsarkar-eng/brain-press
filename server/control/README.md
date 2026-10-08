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

- When someone installs the app, it appears in the dashboard as **pending**.
  Click **Approve** to let that computer work, or leave it / **Block** it if you
  do not recognise it. A new install at home shows up here the moment it runs.
- The **Recent activity** table shows pulls, pushes, restores, deletes, and
  admin logins, with the computer, result, details (site, account, IP), and
  time.
- To cut off a computer immediately, **Block** it. Within a few minutes (and
  before its next cPanel action) the app stops working on that machine.

## Notes & limits

- All times are stored and shown in UTC.
- The app keeps audit events locally and resends them until the dashboard
  confirms, so a dropped connection does not lose a record. A computer kept
  fully offline cannot run cPanel actions, because approval must be re-confirmed
  every 15 minutes.
- The device signs each request with a secret shared only at enrollment, so one
  computer cannot report as another. Keep `config.php` unreadable (the included
  `.htaccess` denies direct web access; serving PHP as source would expose it,
  so confirm `dashboard.php` runs rather than downloads).
- This gate is enforced in the app. Because Brain Press is open source, treat it
  as a strong deterrent and a complete audit trail for your own staff, not as a
  defence against a determined attacker who rebuilds the app — for that, the
  cPanel-side controls above are what matter.
