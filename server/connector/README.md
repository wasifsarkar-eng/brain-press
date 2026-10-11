# Brain Press connector (no-SSH transport) — Phase 1

`brainpress-connector.php` is the piece that lets Brain Press work on live sites
whose host blocks SSH (for example a shared cPanel). It runs **inside the
WordPress site**, next to `wp-config.php`, and does over HTTPS what Brain Press
normally does over SSH: inspect the site, export only this site's tables, import
a database, and archive or extract files.

**This is Phase 1 — the connector only.** The desktop-app side that uploads it
over FTPS, drives it, and adds the per-site dev/live toggle is Phase 2–3 and is
not built yet. You do not need to install anything by hand; when Phase 2 lands,
the app places and removes this file for you.

## How it is meant to work (once the app side exists)

1. For a "live (no-SSH)" target, the app connects by **FTPS** and uploads
   `brainpress-connector.php` plus a one-time secret (`brainpress-connector.secret`)
   next to the site's `wp-config.php`.
2. The app calls the connector over **HTTPS**. Every request is signed with the
   secret (HMAC-SHA256 over `timestamp + "\n" + body`) and rejected if the
   timestamp is more than 5 minutes off, so only the app can drive it.
3. **Bulk data moves over FTPS, not HTTP.** For a pull, the connector writes the
   database dump / file zip into a work folder and the app downloads it by FTPS.
   For a push, the app uploads the dump / zip by FTPS and the connector just
   processes the file already on disk. This sidesteps shared-host limits on HTTP
   upload size and request time.
4. When the sync finishes, the app calls `remove`, which deletes the work
   folder, the secret, and the connector itself — nothing exploitable is left.

## Actions (all POST, JSON body, signed)

| action | does |
| --- | --- |
| `ping` | returns ABSPATH, table prefix, DB name, table list, PHP version, whether ZipArchive exists |
| `export-db` | gzipped dump of only the prefix's tables → `out` |
| `import-db` | executes a gzipped SQL `file` (quote/escape-aware statement splitter) |
| `archive` | zip of site files (skips caches, the work folder, and the connector) → `out` |
| `extract` | extracts a zip `file` into the site |
| `backup` | `export-db` + `archive` into one folder, for Restore |
| `remove` | deletes the work folder, the secret, and the connector |

## Security

- The secret is the only guard, so the app keeps the connector **absent most of
  the time** and uploads it only for a sync, then removes it.
- Requests are signed and timestamped; an unsigned or stale request is refused.
- Only this site's tables (by `$table_prefix`) are ever dumped.
- All paths are confined to the site folder (`..` is refused).
- Serve PHP as PHP: if the host ever served `.php` as plain text the secret file
  could leak, so Phase 2 also writes an `.htaccess` that denies direct access to
  `brainpress-connector.secret` and the work folder.

## Known limits (to validate on a real host in Phase 2)

- Pure-PHP dump/import is slower than `mysqldump`, and very large sites may hit
  `max_execution_time` or `memory_limit`. The dump reads unbuffered and batches
  inserts to keep memory low; chunked/resumable transfer is a later improvement.
- The import splitter is built for the dumps Brain Press produces (standard
  quoting/escaping). It is not a general-purpose SQL parser.
- File sync needs the `ZipArchive` extension; `ping` reports whether it exists.

## Testing

Define `BP_CONNECTOR_NO_RUN` before including the file to call its functions
from a harness. A full database round-trip test (against the bundled MariaDB,
over a local PHP server) comes with the Phase 2 app-side transport.
