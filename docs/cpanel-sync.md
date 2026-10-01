# cPanel sync: design and multi-account strategy

This document explains how Brain Press pulls WordPress sites from cPanel accounts and pushes them back, and the strategies it uses for many sites across many accounts. The last section covers recommended next steps.

## The model

```text
cPanel account (host + username, SSH)
  └─ scanned folders: public_html, plus any addon-domain roots you list
       └─ project: public_html/project37   (WordPress detected, version, wp-config location)
            └─ local site: workspace/project37/brainpress.json → remote { account, path, url, baseline, history }
```

- **Account.** Server hostname, SSH port, cPanel username, sign-in method, folders to scan, and a pinned SSH host key. The password or key passphrase is encrypted with Windows credential protection. Nothing secret is stored in the account record.
- **Project.** A folder found by scanning. Brain Press only reads the project's `wp-config.php` and database when you pick it ("discover many, inspect one").
- **Local site.** A pulled project. Its `brainpress.json` records the account host and username, the remote folder, the live URL, and a *baseline* (post, comment, and user counts at the last sync). It also keeps the last 20 pulls, pushes, and restores.

## Why SSH

A pull needs a streamed archive of the files and a consistent dump of only one site's tables. A push needs a backup, an upload, and an atomic apply. cPanel's web API can list and edit files but cannot export a database, so Brain Press uses SSH for everything:

| Step | Command on the server |
| --- | --- |
| Scan | one `sh` script lists `public_html/*` and reads each `wp-includes/version.php` |
| Inspect | `cat wp-config.php`, then `mysql` queries using the site's own database login; the PHP handler (`ea-php81`, `alt-php83`) from `.htaccess` in the site folder or a parent, and `php -r` as a fallback |
| Pull files | `tar -czf -` streamed over the SSH channel, excluding caches, backups, and nested sites |
| Pull database | `mysqldump` of the tables matching the site's prefix, gzipped, streamed |
| Push | upload to `~/.brainpress/tmp`, verify SHA-256, back up what will change, `tar -xzf` and `mysql` import |

Scripts are sent on stdin to `sh -s`, so the database password never appears in a process list. It travels in `MYSQL_PWD` inside the script. The scripts deliberately skip `~/.my.cnf`, because cPanel writes the account's own MySQL password there and it would override the site's database user.

## Strategies for many sites and many accounts

### Connections

- **One SSH connection per account, reused.** Opening SSH is slow and hosts rate-limit logins. A connection closes after 60 seconds idle.
- **One operation at a time per account.** Shared hosts cap processes per account (CloudLinux LVE limits). A pull on account A waits for a scan on account A to finish.
- **Different accounts run in parallel.** A push to one host doesn't wait for a pull from another.
- **One pull, push, or refresh at a time per local site.**
- **Low priority on the server.** Archive and dump commands run under `nice`, to be polite to shared servers.

### Trust and credentials

- **Host keys are pinned per account.** The first connection shows the SHA-256 fingerprint for confirmation. A later mismatch stops the connection. Changing the server name or port on an account clears the pin.
- **Password or key per account.** Editing an account keeps its saved secret unless you enter a new one. Removing an account deletes its secret.
- **Live database passwords are never stored.** They are read from the server's `wp-config.php` each time.

### Finding projects

- **One command per scan**, however many folders there are. A 66-project account costs one SSH round trip, not 66.
- **Configurable folders.** Addon domains often live outside `public_html` (for example `~/example2.com`). Add those folders to the account.
- **Nested sites are respected.** If `public_html` itself is WordPress and also contains `project1…project66`, pulling the root leaves the nested sites out.

### Data safety

- **Table-prefix isolation.** Only tables starting with the site's `$table_prefix` are dumped, pushed, or backed up. Other sites or apps in a shared database are untouched, and the pull dialog says when the database is shared.
- **Drift check before a database push.** Brain Press compares the live post, comment, and user counts and last-modified dates with the baseline from your last sync. If the live site changed, pushing the database needs explicit acknowledgement. You can always push files only.
- **Backup, then apply.**
  - **Server backup:** before a push, the server copy of every folder and table being replaced goes to `~/.brainpress/backups/<project>/<timestamp>/`. The last five are kept.
  - **Local copy:** the database backup is also downloaded to your computer.
  - **Restore:** Restore replays a backup and first backs up the current state.
  - **Backups from PressDock:** before 0.6.3 (as PressDock) backups went to `~/.pressdock/backups/`. They stay listed in each site's history and Restore still finds them there. New backups go to `~/.brainpress/backups/`.
- **Integrity.** Uploads are checked by size and SHA-256 before anything on the server changes.
- **Environment files are never moved.** `wp-config.php`, `.htaccess`, `.user.ini`, and `php.ini` stay where they are, in both directions.

### URL rewriting

URLs are rewritten locally with the bundled WP-CLI (`search-replace --regex`), which handles serialized PHP data safely. The rule:

- matches `https://`, `http://`, protocol-relative `//`, and JSON-escaped `https:\/\/` forms
- won't match a longer name: rewriting `…/project1` leaves `…/project10` and `…/project1-old` alone
- doesn't touch the `guid` column.

For a push, WP-CLI exports a rewritten copy of the database, so the local database is never changed. The export is then made MySQL-compatible:

- MariaDB's sandbox line is removed.
- The `uca1400` collations are mapped to `utf8mb4_unicode_520_ci`.

### Moving between computers

A local site identifies its account by host and username as well as by id. Copy a workspace to another computer, add the same cPanel account there, and the site links up again.

## Recommended next steps

Listed roughly by value to someone running many client sites:

1. **Staging and production links.** Let one local site link to two remotes: a staging folder, possibly on another account, and production. Push to staging first, then promote. The site record already keeps the account and path per link; it needs a list and a picker in the push dialog.
2. **Brain Press-generated SSH keys.** Generate an ed25519 key per account and show the public key to paste into cPanel's *SSH Access → Import Key → Authorize*. Or, with a cPanel API token, import it automatically. Stored passwords then become unnecessary.
3. **Incremental pushes.** Record a manifest (path, size, hash) at pull time. Push only files that changed. Optionally remove files deleted locally, after showing the list.
4. **Team locking.** Write `~/.brainpress/locks/<project>` during a push so two people can't push the same site at once.
5. **Quota check.** Check free quota before a backup (`quota`, or the cPanel API `Quota::get_quota_info` with a token). Warn before a large backup fills the account.
6. **Deeper drift detection.** Add WooCommerce's HPOS `wc_orders` table and form-plugin entry tables to the baseline, because order and form-submission tables change on the live site constantly.
7. **Hosts without SSH.** Fallback: FTPS for files plus cPanel *Remote MySQL* (allow-list your IP, then use the bundled `mariadb-dump`). It is slower and needs more setup, so treat it as a second transport behind the same interface, not a replacement.
8. **Domain mapping.** With a cPanel API token, read `DomainInfo::domains_data` to show each folder's real domain during scanning, before any site is inspected.

## Testing

`test/cpanel-sync.integration.test.js` runs the full cycle against a simulated cPanel account:

- **Simulated host:**
  - an SSH server (`test-support/fake-cpanel.js`) runs each command in Git Bash, with `HOME` set to a temporary account
  - a separate MariaDB plays the host's database server
  - two WordPress sites (`project1`, `project10`) share one database with different prefixes.
- **What the test does:** host-key trust and mismatch, then scan, inspect, and pull. It checks that URLs are rewritten in plain, JSON-escaped, and serialized forms, and that `project10` is untouched. It then makes local changes, detects drift, blocks and allows the push, verifies the server, restores, refreshes, and deletes.

The test runs on Windows with Git for Windows installed. Before trusting production data to it, still try a staging copy on your real host.
