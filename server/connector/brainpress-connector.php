<?php
// Brain Press connector — the no-SSH transport.
//
// Runs inside a cPanel WordPress site that has SSH blocked. The desktop app
// uploads this file and a secret next to the site's wp-config.php over FTPS,
// then calls it over HTTPS to do the same work it does over SSH elsewhere:
// inspect the site, export only this site's tables, import a database, and
// archive or extract files.
//
// Bulk bytes never travel through this endpoint: the app places payloads next
// to the connector over FTPS and this script only processes files already on
// disk, so a shared host's HTTP upload limits never apply. Every request is
// signed with a per-site secret (HMAC-SHA256) and timestamped against replay.
//
// Security: the connector can read and write this site, so the secret is the
// only thing protecting it. The app keeps it off for most of the time, turns
// it on only for a sync, and removes it (action "remove") afterwards.
declare(strict_types=1);

const BP_SECRET_FILE = 'brainpress-connector.secret';
const BP_WORK_DIR    = 'bp-brainpress-work';
const BP_MAX_SKEW    = 300;          // seconds a request timestamp may differ
const BP_ROWS_PER_INSERT = 200;

@set_time_limit(0);
@ini_set('memory_limit', '512M');

// A test harness defines BP_CONNECTOR_NO_RUN before including this file to call
// individual functions; a real request just runs.
if (!defined('BP_CONNECTOR_NO_RUN')) {
    main();
}

function main(): void
{
    header('Content-Type: application/json');
    try {
        $raw = file_get_contents('php://input') ?: '';
        bp_authenticate($raw);
        $in = json_decode($raw, true);
        if (!is_array($in)) {
            bp_fail('Bad request body.', 400);
        }
        switch ((string) ($in['action'] ?? '')) {
            case 'ping':      bp_ping();          break;
            case 'export-db': bp_export_db($in);  break;
            case 'import-db': bp_import_db($in);  break;
            case 'archive':   bp_archive($in);    break;
            case 'extract':   bp_extract($in);    break;
            case 'backup':    bp_backup($in);     break;
            case 'remove':    bp_remove();        break;
            default:          bp_fail('Unknown action.', 404);
        }
    } catch (Throwable $error) {
        bp_fail($error->getMessage(), 500);
    }
}

// ---- Replies

function bp_ok(array $data = []): void
{
    echo json_encode(['ok' => true] + $data);
    exit;
}

function bp_fail(string $message, int $status = 500): void
{
    http_response_code($status);
    echo json_encode(['ok' => false, 'error' => $message]);
    exit;
}

// ---- Authentication

function bp_secret(): string
{
    $path = __DIR__ . '/' . BP_SECRET_FILE;
    $secret = is_readable($path) ? trim((string) file_get_contents($path)) : '';
    if (strlen($secret) < 32) {
        bp_fail('The connector is not set up on this site.', 403);
    }
    return $secret;
}

function bp_authenticate(string $raw): void
{
    $timestamp = (string) ($_SERVER['HTTP_X_BP_TIMESTAMP'] ?? '');
    $signature = (string) ($_SERVER['HTTP_X_BP_SIGNATURE'] ?? '');
    if (!ctype_digit($timestamp) || abs(time() - (int) $timestamp) > BP_MAX_SKEW) {
        bp_fail('Request timestamp is missing or too old.', 403);
    }
    $expected = hash_hmac('sha256', $timestamp . "\n" . $raw, bp_secret());
    if (!hash_equals($expected, $signature)) {
        bp_fail('Bad signature.', 403);
    }
}

// ---- Paths (every path stays inside the site folder)

function bp_resolve(string $relative): string
{
    $relative = str_replace('\\', '/', $relative);
    if ($relative === '' || strpos($relative, "\0") !== false) {
        bp_fail('A path is required.', 400);
    }
    foreach (explode('/', $relative) as $segment) {
        if ($segment === '..') {
            bp_fail('Paths cannot contain "..".', 400);
        }
    }
    return __DIR__ . '/' . ltrim($relative, '/');
}

// ---- WordPress / database

function bp_wp_config(): array
{
    $path = __DIR__ . '/wp-config.php';
    if (!is_readable($path)) {
        bp_fail('wp-config.php was not found next to the connector.', 500);
    }
    $source = (string) file_get_contents($path);
    $define = static function (string $name) use ($source): string {
        if (preg_match('/define\(\s*[\'"]' . $name . '[\'"]\s*,\s*[\'"](.*?)[\'"]\s*\)/s', $source, $m)) {
            return $m[1];
        }
        return '';
    };
    $prefix = 'wp_';
    if (preg_match('/\$table_prefix\s*=\s*[\'"]([^\'"]+)[\'"]/', $source, $m)) {
        $prefix = $m[1];
    }
    return [
        'name'   => $define('DB_NAME'),
        'user'   => $define('DB_USER'),
        'pass'   => $define('DB_PASSWORD'),
        'host'   => $define('DB_HOST') ?: 'localhost',
        'prefix' => $prefix,
    ];
}

function bp_db(): mysqli
{
    static $db = null;
    if ($db instanceof mysqli) {
        return $db;
    }
    $wp = bp_wp_config();
    $host = $wp['host'];
    $port = 0;
    $socket = '';
    if (strpos($host, ':') !== false) {
        [$host, $tail] = explode(':', $host, 2);
        if (is_numeric($tail)) {
            $port = (int) $tail;
        } else {
            $socket = $tail;
        }
    }
    mysqli_report(MYSQLI_REPORT_OFF);
    $db = @new mysqli($host, $wp['user'], $wp['pass'], $wp['name'], $port, $socket);
    if ($db->connect_errno) {
        bp_fail('Could not connect to the database: ' . $db->connect_error, 500);
    }
    $db->set_charset('utf8mb4');
    return $db;
}

function bp_qid(string $identifier): string
{
    return str_replace('`', '``', $identifier);
}

function bp_prefix_tables(mysqli $db, string $prefix): array
{
    $like = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $prefix) . '%';
    $result = $db->query("SHOW TABLES LIKE '" . $db->real_escape_string($like) . "'");
    $tables = [];
    while ($row = $result->fetch_row()) {
        $tables[] = $row[0];
    }
    sort($tables);
    return $tables;
}

// ---- Actions

function bp_ping(): void
{
    $wp = bp_wp_config();
    $db = bp_db();
    $tables = bp_prefix_tables($db, $wp['prefix']);
    bp_ok([
        'abspath'    => __DIR__,
        'prefix'     => $wp['prefix'],
        'dbName'     => $wp['name'],
        'tables'     => $tables,
        'phpVersion' => PHP_VERSION,
        'zip'        => class_exists('ZipArchive'),
        'tar'        => class_exists('PharData'),
        'stats'      => bp_stats($db, $wp['prefix'], $tables),
    ]);
}

// Counts that let the app warn before a push overwrites a live site that
// changed since the last sync. Missing tables are simply left null.
function bp_stats(mysqli $db, string $prefix, array $tables): array
{
    $has = static fn(string $suffix): bool => in_array($prefix . $suffix, $tables, true);
    $scalar = static function (string $sql) use ($db) {
        $res = @$db->query($sql);
        if (!$res) {
            return null;
        }
        $row = $res->fetch_row();
        return $row ? $row[0] : null;
    };
    $pfx = $db->real_escape_string($prefix);
    return [
        'siteUrl'  => $has('options') ? $scalar("SELECT option_value FROM `{$pfx}options` WHERE option_name='siteurl' LIMIT 1") : null,
        'posts'    => $has('posts') ? $scalar("SELECT COUNT(*) FROM `{$pfx}posts` WHERE post_status NOT IN ('auto-draft','inherit')") : null,
        'comments' => $has('comments') ? $scalar("SELECT COUNT(*) FROM `{$pfx}comments`") : null,
        'users'    => $has('users') ? $scalar("SELECT COUNT(*) FROM `{$pfx}users`") : null,
    ];
}

// Dumps only this site's tables (by prefix) as gzipped SQL to `out`, which the
// app then downloads over FTPS. Uses an unbuffered read so a large table does
// not have to fit in memory.
function bp_export_db(array $in): void
{
    $relative = (string) ($in['out'] ?? (BP_WORK_DIR . '/export.sql.gz'));
    bp_ok(bp_do_export($relative));
}

// Writes the gzipped dump and returns its metadata, without replying, so both
// the export action and a backup can use it.
function bp_do_export(string $relative): array
{
    $out = bp_resolve($relative);
    @mkdir(dirname($out), 0700, true);
    $db = bp_db();
    $wp = bp_wp_config();
    $tables = bp_prefix_tables($db, $wp['prefix']);
    if (!$tables) {
        bp_fail('No tables found for prefix "' . $wp['prefix'] . '".', 500);
    }
    $gz = gzopen($out, 'wb6');
    if (!$gz) {
        bp_fail('Could not write the export file.', 500);
    }
    gzwrite($gz, "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n");
    foreach ($tables as $table) {
        bp_dump_table($db, $table, $gz);
    }
    gzwrite($gz, "SET FOREIGN_KEY_CHECKS=1;\n");
    gzclose($gz);
    return [
        'path'   => $relative,
        'size'   => filesize($out),
        'sha256' => hash_file('sha256', $out),
        'tables' => $tables,
    ];
}

function bp_dump_table(mysqli $db, string $table, $gz): void
{
    $create = $db->query("SHOW CREATE TABLE `" . bp_qid($table) . "`")->fetch_row();
    gzwrite($gz, "DROP TABLE IF EXISTS `" . bp_qid($table) . "`;\n" . $create[1] . ";\n");

    $result = $db->query("SELECT * FROM `" . bp_qid($table) . "`", MYSQLI_USE_RESULT);
    if (!$result) {
        return;
    }
    $fields = $result->fetch_fields();
    $numeric = [];
    foreach ($fields as $index => $field) {
        // MYSQLI_TYPE numeric families stay unquoted; everything else is escaped.
        $numeric[$index] = in_array($field->type, [1, 2, 3, 4, 5, 8, 9, 16, 246], true);
    }
    $rows = [];
    $flush = static function () use (&$rows, $gz, $table) {
        if (!$rows) {
            return;
        }
        gzwrite($gz, "INSERT INTO `" . bp_qid($table) . "` VALUES\n" . implode(",\n", $rows) . ";\n");
        $rows = [];
    };
    while ($row = $result->fetch_row()) {
        $values = [];
        foreach ($row as $index => $value) {
            if ($value === null) {
                $values[] = 'NULL';
            } elseif ($numeric[$index] && $value !== '') {
                $values[] = $value;
            } else {
                $values[] = "'" . $db->real_escape_string((string) $value) . "'";
            }
        }
        $rows[] = '(' . implode(',', $values) . ')';
        if (count($rows) >= BP_ROWS_PER_INSERT) {
            $flush();
        }
    }
    $flush();
    $result->free();
}

// Imports a gzipped SQL file the app uploaded over FTPS. Statements are split
// with quote and escape awareness so values containing ';' are safe.
function bp_import_db(array $in): void
{
    $file = bp_resolve((string) ($in['file'] ?? ''));
    if (!is_readable($file)) {
        bp_fail('The import file was not found.', 400);
    }
    $db = bp_db();
    $db->query('SET FOREIGN_KEY_CHECKS=0');
    $gz = gzopen($file, 'rb');
    if (!$gz) {
        bp_fail('Could not read the import file.', 500);
    }
    $buffer = '';
    $inString = false;
    $quote = '';
    $escaped = false;
    $count = 0;
    while (!gzeof($gz)) {
        $chunk = gzread($gz, 1 << 16);
        $length = strlen($chunk);
        for ($i = 0; $i < $length; $i++) {
            $char = $chunk[$i];
            $buffer .= $char;
            if ($inString) {
                if ($escaped) {
                    $escaped = false;
                } elseif ($char === '\\') {
                    $escaped = true;
                } elseif ($char === $quote) {
                    $inString = false;
                }
            } elseif ($char === "'" || $char === '"' || $char === '`') {
                $inString = true;
                $quote = $char;
            } elseif ($char === ';') {
                $count += bp_run_statement($db, $buffer);
                $buffer = '';
            }
        }
    }
    gzclose($gz);
    $count += bp_run_statement($db, $buffer);
    $db->query('SET FOREIGN_KEY_CHECKS=1');
    bp_ok(['statements' => $count]);
}

function bp_run_statement(mysqli $db, string $statement): int
{
    $statement = trim($statement);
    if ($statement === '' || $statement === ';') {
        return 0;
    }
    if (!$db->query($statement)) {
        throw new RuntimeException('SQL error: ' . $db->error);
    }
    return 1;
}

// Zips the site's files to `out` (downloaded over FTPS afterwards), skipping
// caches, the work folder, and the connector's own files.
function bp_archive(array $in): void
{
    $relative = (string) ($in['out'] ?? (BP_WORK_DIR . '/files.zip'));
    bp_ok(bp_do_archive($relative, (array) ($in['exclude'] ?? [])));
}

function bp_do_archive(string $relative, array $exclude = []): array
{
    if (!class_exists('ZipArchive')) {
        bp_fail('This server has no ZipArchive; file sync over the connector is unavailable.', 500);
    }
    $out = bp_resolve($relative);
    @mkdir(dirname($out), 0700, true);
    $skipNames = array_merge(['cache', 'wp-cache', BP_WORK_DIR], $exclude);
    $zip = new ZipArchive();
    if ($zip->open($out, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        bp_fail('Could not create the archive.', 500);
    }
    $base = realpath(__DIR__);
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($base, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    $count = 0;
    foreach ($iterator as $item) {
        $name = $item->getBasename();
        if (in_array($name, $skipNames, true) || $name === BP_SECRET_FILE || $name === basename(__FILE__)) {
            continue;
        }
        $local = ltrim(str_replace($base, '', $item->getPathname()), '/\\');
        $local = str_replace('\\', '/', $local);
        if (strpos($local, BP_WORK_DIR . '/') === 0) {
            continue;
        }
        if ($item->isDir()) {
            $zip->addEmptyDir($local);
        } else {
            $zip->addFile($item->getPathname(), $local);
            $count++;
        }
    }
    $zip->close();
    return [
        'path'   => $relative,
        'size'   => filesize($out),
        'sha256' => hash_file('sha256', $out),
        'files'  => $count,
    ];
}

// Extracts an archive the app uploaded over FTPS into the site folder. Brain
// Press pushes .tar.gz (the same archive it builds for an SSH push); .zip is
// also accepted.
function bp_extract(array $in): void
{
    $file = bp_resolve((string) ($in['file'] ?? ''));
    if (!is_readable($file)) {
        bp_fail('The archive to extract was not found.', 400);
    }
    if (preg_match('/\.zip$/i', $file)) {
        if (!class_exists('ZipArchive')) {
            bp_fail('This server has no ZipArchive.', 500);
        }
        $zip = new ZipArchive();
        if ($zip->open($file) !== true || !$zip->extractTo(__DIR__)) {
            bp_fail('Could not extract the archive.', 500);
        }
        $count = $zip->numFiles;
        $zip->close();
        bp_ok(['entries' => $count]);
    }
    if (!class_exists('PharData')) {
        bp_fail('This server cannot read .tar.gz (no PharData).', 500);
    }
    try {
        $tar = new PharData($file);
        $tar->extractTo(__DIR__, null, true);
    } catch (Throwable $error) {
        bp_fail('Could not extract the archive: ' . $error->getMessage(), 500);
    }
    bp_ok(['extracted' => true]);
}

// Backs up the current database and files into a folder before a push, so the
// app can offer Restore just as it does over SSH.
function bp_backup(array $in): void
{
    $dir = trim((string) ($in['dir'] ?? (BP_WORK_DIR . '/backup-' . date('Ymd-His'))), '/');
    $result = ['dir' => $dir, 'db' => bp_do_export($dir . '/db.sql.gz')];
    if (class_exists('ZipArchive')) {
        $result['files'] = bp_do_archive($dir . '/files.zip');
    }
    bp_ok($result);
}

// Removes the connector and its secret from the site. The app calls this when
// a sync finishes, so nothing exploitable is left behind.
function bp_remove(): void
{
    $work = __DIR__ . '/' . BP_WORK_DIR;
    if (is_dir($work)) {
        $items = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($work, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($items as $item) {
            $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
        }
        @rmdir($work);
    }
    @unlink(__DIR__ . '/' . BP_SECRET_FILE);
    // Report before the connector deletes itself.
    echo json_encode(['ok' => true, 'removed' => true]);
    @unlink(__FILE__);
    exit;
}
