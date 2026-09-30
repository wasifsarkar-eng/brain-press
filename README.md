# PressDock

PressDock is an open-source, local-first Windows desktop workspace for WordPress development. The Windows x64 build manages its own PHP, MariaDB, WordPress core, and Git runtimes. Site files stay in a user-selected workspace; databases, runtime configuration, credentials, and logs stay in the current user's application data folder.

## Standalone Windows architecture

- PHP 8.4 NTS serves each requested site with PHP's built-in development server, bound to loopback. This is intended for local development, not production hosting.
- One MariaDB 11.8 LTS process is shared by sites. Its data directory is outside the workspace and never stored in Google Drive/OneDrive folders.
- Each site gets a separate database and randomly generated database user/password. MariaDB only listens on `127.0.0.1`; credentials are encrypted with Electron `safeStorage` and the `wp-config.php` is excluded from Git.
- WordPress 7.1.2 core is fetched from WordPress.org during packaging, file-checksum verified, then bundled for offline first-site creation. Later versions can be downloaded and cached separately.
- MinGit 2.55.0.5 is bundled. PressDock invokes its absolute executable path, not the system `PATH`.
- Site URLs use `http://localhost:<port>`. Wildcard `.localhost` subdomains did not resolve reliably on the target Windows machine, so no hosts-file changes are needed.

The installer bundles Electron and these runtime components. End users do not need Docker, Node.js, npm, PHP, MariaDB, a web server, Git, XAMPP, WAMP, or LocalWP installed separately. Local site start/stop works offline after installation. Downloading WordPress updates, plugins/themes, or using Git remotes requires internet access.

## User data and workspace

The user-selected workspace contains portable site projects:

```text
workspace/
	studio-north/
		wp-admin/
		wp-content/
		wp-includes/
		wp-config.php
		pressdock.json
```

Runtime binaries are installed under the application resources. Mutable application data lives under Electron's per-user `userData` directory:

```text
PressDock/
	runtime/       # bundled PHP, MariaDB, MinGit, and WordPress core
	data/mariadb/  # shared local database files; keep outside sync folders
	data/config/   # encrypted credentials, runtime settings, PHP config
	data/logs/
	backups/
	cache/
```

The user can place the project workspace in a Google Drive for desktop or OneDrive folder. PressDock has no Drive API/OAuth integration. Do not put the running database directory in a cloud-synced folder. Copying a site folder alone does not copy its database; portable database export/import and full backups are future work.

## Site lifecycle

1. Create a site. PressDock copies verified WordPress core, initializes the shared MariaDB instance if needed, creates a dedicated database/user, writes `wp-config.php` and `pressdock.json`, and initializes a local Git repository.
2. Click **Start**. PressDock checks its bundled PHP extensions, starts MariaDB if needed, starts PHP on the site's allocated local port, and probes the site before reporting it as running.
3. Open the displayed URL and complete WordPress's normal first-run setup in the browser.
4. Stop or restart the site's PHP server independently. The shared database stays available while PressDock is open and stops on app exit.

Actual PHP child-process state is used for site status; the persisted status field is informational only. Each site keeps its allocated port, and ports saved by stopped sites are never given to new sites. Port conflicts with other software produce an actionable error rather than silently selecting a different saved site URL.

If PressDock crashes, its PHP and MariaDB servers can keep running. On the next start PressDock reclaims them, but only when it can prove they are its own:

- **PHP:** the server must answer the site's secret health token, and its recorded PID must be `php.exe`.
- **MariaDB:** the server must accept this installation's random root password.

Any other process holding the port is reported, never stopped.

## Git

PressDock bundles MinGit and supports local initialization, status, HTTPS/SSH remote configuration, local commits, push, and pull. New repositories receive a local PressDock identity only when no identity is configured for that repository. Remote authentication uses Git's standard credential and SSH mechanisms; interactive terminal prompts are disabled in the desktop app and failures are reported in the UI.

The site list shows **Remote connected** only when the repository has a configured remote. A repository without one shows **Local only**.

## Remote connections and deployment (not yet available)

Remote deployment is **not implemented** in this build. The **Add cPanel connection** dialog saves connection details: host names, usernames and paths go in PressDock's settings, and passwords and passphrases are encrypted with Electron `safeStorage`. Nothing is sent to or tested against a server.

The source contains groundwork for a later project-scoped deployment model: discover many sites, inspect one, deploy one, across local, staging and production environments. The planned safeguards are production confirmation, URL replacement through WP-CLI, and deployment history. That groundwork is deliberately inert:

- The SSH, file-transfer and WP-CLI managers throw a "not implemented" error unless a real implementation is injected. They never report a success they did not perform.
- A deployment is refused unless a backup provider exists, and no provider exists yet.
- The deployment, discovery and validation calls are not exposed to the app window.

## Logs and troubleshooting

Runtime logs are under the per-user PressDock `data/logs` directory. If PHP or MariaDB is missing or fails validation, the app reports that directly and does not fall back to a system installation. A MariaDB port conflict is reported with the selected port. If an active workspace is cloud-synced, keep the database files in PressDock's local app-data directory to avoid file-locking and sync conflicts.

The WordPress setup page appearing on a new site's first open is expected. The local site is not ready for login until that setup is completed.

## Development

Builds currently target Windows x64 only. Build preparation downloads the pinned PHP, MariaDB, and MinGit Windows packages, verifies the official SHA-256 checksums, downloads current stable WordPress core, and verifies core files against WordPress.org's checksum API.

Requirements for developers/build machines: Node.js 20+ and npm. No external Docker/PHP/MariaDB/Git installs are needed to run the Windows build's integration tests after runtime staging.

```powershell
npm install
npm test
npm start
```

`npm test` runs unit tests, plus integration tests against real PHP, MariaDB, Git and WordPress when runtimes are staged in `build/runtime` (run `npm run prepare:win-runtime` first). The WordPress.org download test is skipped by default; `npm run test:network` includes it. `npm start` launches Electron through `scripts/start.js`, which clears `ELECTRON_RUN_AS_NODE`. VS Code terminals set that variable, and it would otherwise start Electron as plain Node.

The UI fonts (DM Sans and Space Grotesk, SIL OFL 1.1) are bundled in `assets/fonts`, so the app makes no font requests to the internet.

Prepare verified runtime resources, then build the interactive installer and portable executable:

```powershell
npm run prepare:win-runtime
npm run dist:win
```

The installer lets the user choose its installation directory. The portable executable can be placed in a chosen folder; persistent site/database data remains in the per-user application data directory. Build artifacts are written to `release/`. macOS/Linux runtimes and packages are not implemented.

## Licensing

PressDock application source is MIT-licensed; see [LICENSE](LICENSE). Bundled runtime projects retain their own licenses and upstream notices. See [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). Review GPL source-availability and notice obligations before redistributing a release; this documentation is not legal advice.

## Current limitations

- PHP version is fixed to the bundled 8.4 runtime; MariaDB uses one shared 11.8.9 instance; WordPress packaging pins the current version recorded in `runtime-manifest.json`.
- PHP's built-in web server is a development server, not a production server.
- The browser-based WordPress first-run setup is supported; an automated setup wizard inside PressDock is not implemented.
- Database import/export, backups, snapshots, site deletion, SSL, custom domains, and upgrade/migration workflows are not implemented.
- Git push/pull depend on normal remote credentials. No account/OAuth provider integration exists.
- Remote cPanel/SSH deployment is not implemented; saved connections are stored for future use only.
- Installer/portable builds and runtime integration tests target Windows x64. A clean-machine installer/portable acceptance test and a full reboot test are still required before claiming production readiness.