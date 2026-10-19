# Brain Press

Brain Press is an open-source Windows desktop app for working on WordPress sites that live on cPanel hosting. Connect one or more cPanel accounts, browse the WordPress projects in `public_html`, pull one to your computer with its database, change it locally, and push it back. The server is backed up before every push.

```text
cPanel account                      This computer
public_html/project1   ──pull──▶    workspace/project1  (runs at http://localhost:8012)
public_html/project2   ◀──push──    edit themes, plugins, content
public_html/project…                URLs rewritten for localhost, then back to the live URL
```

Everything a site needs locally is bundled: PHP 8.1, 8.2, 8.3 and 8.4, MariaDB 11.8, WordPress core, and WP-CLI. Nothing else has to be installed.

## What you need on the hosting side

- **SSH access for the cPanel account.** Brain Press signs in with the cPanel username over SSH, using the account password or an SSH key. Many hosts enable SSH on request; some use a port other than 22.
- Standard cPanel tools: `sh`, `tar`, `gzip`, `mysql`, and `mysqldump`. These are present on cPanel servers.
- WP-CLI is **not** needed on the server. Brain Press runs its own copy locally.

## Workflow

1. **Add a cPanel account**: a name, the server hostname, SSH port, cPanel username, and a password or SSH key. The first connection shows the server's SSH fingerprint; confirm it once. Brain Press refuses to connect if it ever changes.
2. **Browse projects.** Brain Press lists every folder in `public_html` (and any extra folders you add, such as addon-domain roots) and marks which ones are WordPress sites. The whole account is scanned with one SSH command; nothing is inspected until you pick a site.
3. **Pull a project.** Brain Press reads that site's `wp-config.php` on the server, then downloads:
   - the files, except caches, backups, logs, and any other WordPress sites nested inside the folder
   - only that site's database tables (by table prefix), even if the database is shared.

   It creates a local database, points a copy of `wp-config.php` at it, and rewrites the live URL to `http://localhost:<port>` everywhere, including serialized PHP data and JSON-escaped block markup.
4. **Work locally.** Start the site, edit files in the workspace folder, and log in at `/wp-admin/`.
5. **Push it back.** Choose what to push: database, themes, plugins, uploads, or core files. Brain Press then:
   - checks whether the live site changed since your last sync (posts, orders, comments, or users) and makes you acknowledge that before it overwrites the live database
   - backs up exactly what it will overwrite into `~/.brainpress/backups/` on the server, and keeps a local copy of the database backup
   - uploads the changes, verifies them by size and SHA-256, applies them, and checks the site URL afterwards.
6. **Undo if needed.** Every push is listed in the site's history with a **Restore** button. Restore puts the server back as it was, after backing up the current state first.

**Refresh from cPanel** replaces the local copy with the current live site, backing up the local database first.

### What a push never does

- It never changes the server's `wp-config.php`, `.htaccess`, `.user.ini`, or `php.ini`.
- It never touches database tables that belong to other sites or apps sharing the database.
- It never deletes files on the server. Files you removed locally stay on the server.
- It never pushes `.git`, `node_modules`, caches, or log files.

## Multiple cPanel accounts

Add as many accounts as you have. Each keeps its own credentials, trusted host key, and list of folders to scan. Brain Press holds one SSH connection per account: work on the same account runs one step at a time, because shared hosts limit processes per account, while different accounts run in parallel. Each local site remembers which account and folder it came from. See [docs/cpanel-sync.md](docs/cpanel-sync.md) for the full model and the strategies behind it.

## Local sites and database tools

- **New blank site** creates a fresh WordPress install, for work that does not start from a live site.
- **Export / Import** a site's local database as `.sql` or `.sql.gz`. An import backs up the current database first.
- **Delete** moves the site folder to the Recycle Bin and removes its local database, database user, and saved secrets.

### Per-site tools

Each site's panel has these tools; most are also in the **Sites** menu and the right-click menu.

- **WP Admin (Ctrl+Shift+L):** opens the site's dashboard in your browser, already logged in. If the site is stopped, it starts first; with several administrators, Brain Press asks which one.
  - It uses a single-use link that expires after one minute. No password is stored or shown.
  - The link is handled by a small must-use plugin, `wp-content/mu-plugins/brainpress-login.php`. It works only for requests from this computer and is never pushed to cPanel or committed to Git.
- **PHP version:** click the PHP card to choose PHP 8.1, 8.2, 8.3 or 8.4. A running site restarts on the new version.
  - When you pull a site, Brain Press reads the server's PHP from the cPanel handler in `.htaccess` (`ea-php81`, `alt-php83`) and uses the same version locally when it is bundled.
  - Each site has its own `php.ini` (**Edit php.ini** in the same dialog). Lines you add below the marker are kept when Brain Press updates the file.
- **WordPress version:** click the WordPress card to choose a release; the list is the newest of each branch, from WordPress.org. Brain Press then:
  - backs up the local database
  - installs that core with WP-CLI
  - checks it against WordPress.org's checksums
  - updates the database.

  It changes only the local copy. If the live site runs a different version, the site panel and the push dialog say so: pushing with **WordPress core and other files** ticked would change the live version too.
- **Plugins:** lists installed plugins with an on/off switch for each, plus **Deactivate all**.
  - The switches run through WP-CLI with every other plugin skipped, so they work even when a plugin crashes the site.
  - The changes are local; they reach the live site only with a database push.

Each site keeps its own port, and ports of stopped sites are never given to new sites. If Brain Press crashes, its PHP and MariaDB servers can keep running. On the next start Brain Press reclaims them, but only when it can prove they are its own:

- **PHP:** the server must answer the site's secret health token, and its recorded PID must be `php.exe`.
- **MariaDB:** the server must accept this installation's random root password.

Any other process holding the port is reported, never stopped.

## The window

- **Title bar:** **File**, **Sites**, **View** and **Help** menus open from the title bar, or with Alt+F, Alt+S, Alt+V and Alt+H.
- **Toolbar:** the main actions, a search box for the current list, and the local MariaDB status.
  - When the status shows stopped, clicking it starts MariaDB.
- **Sidebar:** switches between cPanel accounts, local sites and Settings.
  - It also lists every local site, with a dot showing whether it is running.
- **Site menu:** right-click a site (or use its **…** button) for every action on that site.
- **Status bar:** the runtime, the workspace folder and the credit.
- **Window size:** Brain Press reopens at the size and place you left it. If that place is no longer on a screen, it opens at the same size instead.

| Shortcut | Action |
| --- | --- |
| Ctrl+N | New blank site |
| Ctrl+Shift+N | Add cPanel account |
| Ctrl+Shift+O | Open the workspace folder |
| F5 / Shift+F5 / Ctrl+Shift+F5 | Start / stop / restart the selected site |
| Ctrl+B | Open the selected site in the browser |
| Ctrl+E | Open the selected site's folder |
| Ctrl+Shift+P | Push the selected site to cPanel |
| Ctrl+1 / Ctrl+2 / Ctrl+, | cPanel accounts / Local sites / Settings |
| Ctrl+F | Search the current list |
| ↑ ↓, Enter, Delete | In the site list: move, start or open, delete |
| Ctrl+R, Ctrl+= / Ctrl+- / Ctrl+0, F11 | Reload, zoom, full screen |
| F1 | Documentation |

## Themes

Pick a theme in **Settings** or from **View ▸ Theme**. The choice is remembered.

| Modern Dark (default) | Terminal | Kinetic |
| --- | --- | --- |
| ![Modern Dark](docs/screenshots/theme-modern-dark.jpg) | ![Terminal](docs/screenshots/theme-terminal.jpg) | ![Kinetic](docs/screenshots/theme-kinetic.jpg) |

| Claymorphism | Enterprise |
| --- | --- |
| ![Claymorphism](docs/screenshots/theme-claymorphism.jpg) | ![Enterprise](docs/screenshots/theme-enterprise.jpg) |

- **Modern Dark:** near-black with soft indigo light, ambient glows, and a spotlight that follows the pointer.
- **Terminal:** a phosphor monitor: monospace, green on black, bracketed commands, scanlines, and a blinking cursor.
- **Kinetic:** oversized uppercase type, acid yellow selection floods, and a status bar that scrolls like a marquee.
- **Claymorphism:** a light theme of soft clay shapes on pale lavender. Buttons squish when pressed.
- **Enterprise:** a light SaaS look with white surfaces, slate text, indigo-to-violet gradients, and brand-tinted shadows.

All five themes are based on the [designprompts.dev](https://www.designprompts.dev) design styles of the same names. Every theme uses the same screens and changes only colours, type, shapes, shadows and motion. The theme fonts are bundled, so Brain Press makes no font requests. Animations stop when Windows' **Animation effects** setting is off.

## Git (optional add-on)

Git is not needed for anything above. To version a site's files, open the site, expand **Git**, and choose **Enable Git for this site**. Brain Press uses its bundled MinGit and adds a `.gitignore` that excludes:
- `wp-config.php`
- uploads
- Brain Press's local-only files.

It supports commit, push and pull to a remote you choose. Remote authentication uses Git Credential Manager or SSH keys.

**Branches:** you work on `staging`, and `main` holds the work you have signed off.
- New repositories start on `staging`.
- Repositories created before 0.6.3 start on `master`. The Git panel offers **Rename master to staging** for those. A remote `master` branch is not deleted.
- **Merge staging into main** brings `main` up to date with everything committed on `staging`:
  - When `main` has no commits of its own, it simply moves forward. Otherwise Brain Press makes a merge commit.
  - Uncommitted changes are refused; commit them first.
  - If the same lines changed on both branches, the merge is cancelled and the conflicting files are listed. Brain Press never leaves a repository half-merged, and you are always back on `staging` afterwards.
  - When a remote is connected, you can push both branches in the same step.

These are Git branches only. They are not a staging copy of the site on cPanel.

## Company management (optional)

For teams, Brain Press can require every install to be approved from a dashboard
you host, and report every cPanel action (pull, push, restore, delete, admin
login) there with who, when, which computer, and which public IP. A computer you
have not approved — or one you block — cannot use cPanel. The app shows each
user, in Settings, that it is managed and its approval status.

Clicking a computer in the dashboard opens its own page: its counts, a chart of
the last fortnight, its cPanel accounts and sites, and its full activity, which
can be filtered and downloaded as CSV. Approving or blocking takes effect on
that computer's next cPanel action, and within about a minute while it is idle.

This is off unless you bundle a `control.config.json` pointing at your
dashboard. Setup (a small PHP + MySQL service for your own cPanel, e.g.
Hostinger) is in [server/control/README.md](server/control/README.md). That file
also covers the settings for networks where the dashboard is hard to reach:
spare addresses (`fallbackUrls`), an explicit `proxy` for offices whose proxy
Windows does not know about, and how long an approved computer may keep working
during an outage (`offlineGraceMinutes`). The app otherwise follows whatever
proxy Windows is set to use.

The strongest protection is still on the hosting side: set cPanel accounts up
yourself, give each person their own SSH key, and restrict SSH to your office IP
where you can.

## Updates

Brain Press updates itself. You build a new version and copy three files from
`release/` to an update folder on your server; every installed copy checks that
folder, downloads a newer build quietly, and installs it when the app next
quits. Settings shows the state and offers **Restart and update now**, which is
refused while a pull or push is running, and **Help ▸ Check for updates…** looks
straight away. The address is `build.publish` in `package.json`.

See [docs/updates.md](docs/updates.md) — including why a code-signing
certificate matters once updates are automatic.

## Where things are stored

```text
Your workspace folder (any folder; it can be in OneDrive or Google Drive)
  project1/            site files + brainpress.json (no passwords)

%APPDATA%\Brain Press\BrainPress\  (per-user app data)
  data/mariadb/        local databases; keep out of cloud-synced folders
  data/config/         encrypted credentials, php.ini, runtime settings
  data/config/sites/   each site's own php.ini
  data/logs/           runtime and per-site PHP logs
  backups/<site id>/   database backups taken at pulls, refreshes, imports, and pushes
```

cPanel accounts are saved in `%APPDATA%\Brain Press\brainpress.json`, without secrets. On each cPanel account, Brain Press only writes to `~/.brainpress/` (mode 700): short-lived uploads in `tmp/`, and the last five push backups per project in `backups/`.

### Upgrading from PressDock

Brain Press was called PressDock up to version 0.2.0. On its first start, Brain Press copies `%APPDATA%\PressDock` to `%APPDATA%\Brain Press`: accounts, saved passwords, local databases, and backups. PressDock must be closed first; if it is still running, Brain Press says so and changes nothing. The PressDock folder is left in place with a note, and can be deleted once Brain Press shows your accounts and sites.

- Each site's `pressdock.json` is renamed to `brainpress.json` the first time Brain Press reads it.
- Existing local databases keep their `pressdock_…` names.
- On the server, new backups go to `~/.brainpress/`. Backups that PressDock made in `~/.pressdock/` stay listed in each site's history and can still be restored.
- The installer installs Brain Press next to PressDock. Uninstall PressDock from Windows Settings when you no longer need it.

Passwords and key passphrases are encrypted with Windows credential protection (Electron `safeStorage`). A live site's database password is read from its `wp-config.php` on the server when needed and is never saved on your computer.

## Current limitations

- **Hosting:** SSH access is required. Hosts that only offer FTP are not supported yet; see the strategy notes in [docs/cpanel-sync.md](docs/cpanel-sync.md).
- **Site types:** WordPress multisite networks are refused. So are sites whose WordPress Address and Site Address differ.
- **Pushes:**
  - Pushes send whole folders, not only changed files.
  - Deleted files are not removed on the server.
- **URLs:** the `www.` and non-`www.` forms of the live host are both rewritten when pulling. Other hostnames that also point at the site are not.
- **Local server:** PHP's built-in web server is a development server. Local sites run on `http://localhost:<port>`, without SSL or custom domains.
- **New sites:** new blank sites use the bundled WordPress version and finish setup in the browser. Changing a site's WordPress version, and listing versions, needs an internet connection to WordPress.org. These two calls go straight out and do not follow a Windows proxy, so on a network that requires one they fail even though the company dashboard still works.
- **PHP:** only the bundled PHP versions can be used (8.1, 8.2, 8.3, 8.4). A site whose server runs another version (for example 7.4 or 8.5) uses PHP 8.4 locally.
- **Platform:** Windows x64 only.
- **Testing:** pull, push, restore, and refresh are tested end to end against a simulated cPanel account (Git Bash behind an SSH server, with a separate MariaDB as the host database). Try a staging copy on your real host before relying on it for production sites. A clean-machine installer test is also still to do.

## Development

Requirements: Windows x64, Node.js 20+, and Git for Windows (used by the cPanel integration test).

```powershell
npm install
npm run prepare:win-runtime   # downloads and checksum-verifies PHP, MariaDB, MinGit, WP-CLI, WordPress
npm test                      # unit + integration tests, including a full pull/push/restore round trip
npm start
npm run dist:win              # installer and portable build in release/
npm run smoke:win             # launches the packaged app to check it starts
```

- `npm run test:network` also runs the test that downloads WordPress from WordPress.org.
- Test files run one at a time, because several of them start their own MariaDB.
- `npm start` goes through `scripts/start.js`, which clears `ELECTRON_RUN_AS_NODE`. VS Code terminals set that variable, and it would otherwise start Electron as plain Node.
- The UI fonts (Inter, JetBrains Mono, Space Grotesk, DM Sans, Nunito, and Plus Jakarta Sans; all SIL OFL 1.1) are bundled in `assets/fonts`, so the app makes no font requests to the internet.

## Licensing

Brain Press's own source is MIT-licensed; see [LICENSE](LICENSE). Bundled runtimes and dependencies keep their own licenses; see [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). MariaDB, Git for Windows, and WordPress are GPL-licensed. Before you publish installers, check your obligation to offer their source code. This is not legal advice.
