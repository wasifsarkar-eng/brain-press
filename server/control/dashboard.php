<?php
// Brain Press company dashboard. Open this file in a browser, sign in with the
// dashboard password from config.php, and you see every computer running Brain
// Press, approve or block each one, and read the full activity log.
declare(strict_types=1);

require __DIR__ . '/lib.php';
bp_migrate();

session_start();
$config = bp_config();

// --- Sign in / out
if (isset($_GET['logout'])) {
    session_destroy();
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && isset($_POST['password'])) {
    if (password_verify((string) $_POST['password'], $config['dashboard_password_hash'])) {
        session_regenerate_id(true);
        $_SESSION['bp_admin'] = true;
    } else {
        $loginError = 'Wrong password.';
    }
}
$authed = !empty($_SESSION['bp_admin']);

// A CSRF token guards the approve/block actions.
if ($authed && empty($_SESSION['bp_csrf'])) {
    $_SESSION['bp_csrf'] = bin2hex(random_bytes(16));
}

function bp_h(?string $value): string
{
    return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8');
}

// Decodes a stored inventory column (accounts or sites) to an array.
function bp_list(?string $json): array
{
    $data = json_decode((string) $json, true);
    return is_array($data) ? $data : [];
}

// Pulls the readable bits out of an event's detail JSON for its own columns.
function bp_detail(?string $json): array
{
    $d = json_decode((string) $json, true);
    if (!is_array($d)) {
        return ['site' => '', 'who' => '', 'extra' => (string) $json];
    }
    $who = trim(($d['account'] ?? '') . ($d['host'] ? '@' . $d['host'] : ''), '@');
    $extra = [];
    if (!empty($d['remotePath'])) $extra[] = $d['remotePath'];
    if (!empty($d['scopes'])) $extra[] = 'parts: ' . implode(', ', (array) $d['scopes']);
    if (!empty($d['backupId'])) $extra[] = 'backup ' . $d['backupId'];
    if (!empty($d['message'])) $extra[] = $d['message'];
    return ['site' => (string) ($d['site'] ?? ''), 'who' => $who, 'extra' => implode(' · ', $extra)];
}

// A readable label for how a cPanel account signs in.
function bp_auth_label(?string $type): string
{
    switch ((string) $type) {
        case 'key': return 'SSH key';
        case 'password': return 'password';
        case 'connector': return 'live · FTP';
        default: return (string) $type ?: '—';
    }
}

// "3 minutes ago" style, from a UTC datetime string.
function bp_ago(?string $utc): string
{
    if (!$utc) return 'never';
    $then = strtotime($utc . ' UTC');
    if (!$then) return (string) $utc;
    $diff = time() - $then;
    if ($diff < 60) return 'just now';
    if ($diff < 3600) return floor($diff / 60) . ' min ago';
    if ($diff < 86400) return floor($diff / 3600) . ' h ago';
    return floor($diff / 86400) . ' d ago';
}

// --- Approve / block a device
if ($authed && ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && isset($_POST['device_id'], $_POST['set_status'])) {
    if (!hash_equals($_SESSION['bp_csrf'], (string) ($_POST['csrf'] ?? ''))) {
        http_response_code(403);
        exit('Bad CSRF token.');
    }
    $status = $_POST['set_status'];
    if (in_array($status, ['approved', 'blocked', 'pending'], true)) {
        bp_db()->prepare('UPDATE devices SET status = ? WHERE id = ?')->execute([$status, (string) $_POST['device_id']]);
    }
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

// --- Request (or cancel) a remote wipe of a device's Brain Press data
if ($authed && ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && isset($_POST['device_id'], $_POST['wipe'])) {
    if (!hash_equals($_SESSION['bp_csrf'], (string) ($_POST['csrf'] ?? ''))) {
        http_response_code(403);
        exit('Bad CSRF token.');
    }
    $command = $_POST['wipe'] === 'cancel' ? '' : 'wipe';
    bp_db()->prepare('UPDATE devices SET pending_command = ?, command_requested_at = ?, command_done_at = NULL WHERE id = ?')
        ->execute([$command, gmdate('Y-m-d H:i:s'), (string) $_POST['device_id']]);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

// --- Remove a device row (e.g. an old wiped machine). The same computer can
// then re-enrol fresh the next time Brain Press runs on it.
if ($authed && ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && isset($_POST['device_id'], $_POST['remove_device'])) {
    if (!hash_equals($_SESSION['bp_csrf'], (string) ($_POST['csrf'] ?? ''))) {
        http_response_code(403);
        exit('Bad CSRF token.');
    }
    bp_db()->prepare('DELETE FROM devices WHERE id = ?')->execute([(string) $_POST['device_id']]);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

// --- Activity filters, shared by the overview, a device's page, and the export

function bp_filters(): array
{
    return [
        'device'  => (string) ($_GET['device'] ?? ''),
        'action'  => (string) ($_GET['action'] ?? ''),
        'outcome' => (string) ($_GET['outcome'] ?? ''),
        'q'       => trim((string) ($_GET['q'] ?? '')),
    ];
}

// Builds the WHERE clause and its bound values. Everything the visitor typed is
// bound, never put into the SQL text.
function bp_where(array $f): array
{
    $sql = [];
    $args = [];
    if ($f['device'] !== '') {
        $sql[] = 'e.device_id = ?';
        $args[] = $f['device'];
    }
    if ($f['action'] !== '') {
        $sql[] = '(e.action = ? OR (e.action = "" AND e.type = ?))';
        $args[] = $f['action'];
        $args[] = $f['action'];
    }
    if ($f['outcome'] !== '') {
        $sql[] = 'e.outcome = ?';
        $args[] = $f['outcome'];
    }
    if ($f['q'] !== '') {
        $sql[] = '(e.detail LIKE ? OR e.ip LIKE ? OR e.action LIKE ? OR d.hostname LIKE ? OR d.os_user LIKE ?)';
        $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $f['q']) . '%';
        array_push($args, $like, $like, $like, $like, $like);
    }
    return [$sql ? ' WHERE ' . implode(' AND ', $sql) : '', $args];
}

function bp_events(array $f, int $limit, int $offset = 0): array
{
    [$where, $args] = bp_where($f);
    $limit = max(1, min(1000, $limit));
    $offset = max(0, $offset);
    $stmt = bp_db()->prepare(
        'SELECT e.*, d.hostname, d.os_user FROM events e LEFT JOIN devices d ON d.id = e.device_id'
        . $where . " ORDER BY e.id DESC LIMIT $limit OFFSET $offset"
    );
    $stmt->execute($args);
    return $stmt->fetchAll();
}

function bp_events_count(array $f): int
{
    [$where, $args] = bp_where($f);
    $stmt = bp_db()->prepare('SELECT COUNT(*) FROM events e LEFT JOIN devices d ON d.id = e.device_id' . $where);
    $stmt->execute($args);
    return (int) $stmt->fetchColumn();
}

// Actions per day for the little bar chart, oldest first.
function bp_daily(string $deviceId, int $days = 14): array
{
    $from = gmdate('Y-m-d', time() - ($days - 1) * 86400) . ' 00:00:00';
    $sql = 'SELECT DATE(at) AS day, COUNT(*) AS total, SUM(outcome = "error") AS errors FROM events WHERE at >= ?';
    $args = [$from];
    if ($deviceId !== '') {
        $sql .= ' AND device_id = ?';
        $args[] = $deviceId;
    }
    $stmt = bp_db()->prepare($sql . ' GROUP BY DATE(at)');
    $stmt->execute($args);
    $byDay = [];
    foreach ($stmt->fetchAll() as $row) {
        $byDay[(string) $row['day']] = ['total' => (int) $row['total'], 'errors' => (int) $row['errors']];
    }
    $series = [];
    for ($i = $days - 1; $i >= 0; $i--) {
        $day = gmdate('Y-m-d', time() - $i * 86400);
        $series[] = ['day' => $day] + ($byDay[$day] ?? ['total' => 0, 'errors' => 0]);
    }
    return $series;
}

function bp_device(string $id): ?array
{
    $stmt = bp_db()->prepare('SELECT * FROM devices WHERE id = ?');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    return $row ?: null;
}

// Keeps the current filters when building a link.
function bp_link(array $extra = []): string
{
    $params = array_filter(array_merge(bp_filters(), $extra), static fn($v) => $v !== '' && $v !== null);
    return '?' . http_build_query($params);
}

// The Approve / Block / Reset / Wipe / Remove controls for one computer, shared
// by the overview cards and the computer's own page.
function bp_device_actions(array $d, string $csrf): string
{
    $hidden = '<input type="hidden" name="csrf" value="' . bp_h($csrf) . '">'
        . '<input type="hidden" name="device_id" value="' . bp_h($d['id']) . '">';
    $html = '';
    foreach ([['approved', 'Approve', 'primary'], ['blocked', 'Block', ''], ['pending', 'Reset', '']] as [$status, $label, $cls]) {
        if ($d['status'] === $status) {
            continue;
        }
        $html .= '<form class="inline" method="post">' . $hidden
            . '<input type="hidden" name="set_status" value="' . $status . '">'
            . '<button class="sm ' . $cls . '" type="submit">' . $label . '</button></form>';
    }
    $html .= '<span class="spacer"></span>';
    $name = bp_h(addslashes((string) $d['hostname']));
    if (($d['pending_command'] ?? '') === 'wipe') {
        $html .= '<span class="tag blocked" title="Requested ' . bp_h($d['command_requested_at'] ?? '') . ' UTC">wipe pending…</span>'
            . '<form class="inline" method="post">' . $hidden
            . '<input type="hidden" name="wipe" value="cancel">'
            . '<button class="sm" type="submit">Cancel wipe</button></form>';
    } else {
        if (!empty($d['command_done_at'])) {
            $html .= '<span class="muted sm" title="' . bp_h($d['command_done_at']) . ' UTC">wiped ✓</span>';
        }
        $html .= '<form class="inline" method="post" onsubmit="return confirm(\'Wipe ALL Brain Press data (accounts, saved passwords, local databases, backups and site folders) on ' . $name . '? This cannot be undone. The employee\\\'s other files are not touched.\');">'
            . $hidden . '<input type="hidden" name="wipe" value="wipe">'
            . '<button class="sm danger" type="submit">Wipe data</button></form>';
    }
    $html .= '<form class="inline" method="post" onsubmit="return confirm(\'Remove ' . $name . ' from the dashboard? Use this for an old or wiped machine. If the same computer runs Brain Press again it will appear here fresh to approve.\');">'
        . $hidden . '<input type="hidden" name="remove_device" value="1">'
        . '<button class="sm" type="submit" title="Remove this device row">Remove</button></form>';
    return $html;
}

// The activity list with its filters and paging, shared by both pages.
function bp_activity_section(array $events, array $f, array $actionOptions, int $total, int $page, int $pageCount, bool $forDevice): string
{
    $opt = static function (string $value, string $label, string $current): string {
        return '<option value="' . bp_h($value) . '"' . ($current === $value ? ' selected' : '') . '>' . bp_h($label) . '</option>';
    };
    $actions = $opt('', 'Any action', $f['action']);
    foreach ($actionOptions as $name) {
        $actions .= $opt((string) $name, (string) $name, $f['action']);
    }
    $outcomes = $opt('', 'Any result', $f['outcome']) . $opt('ok', 'ok', $f['outcome']) . $opt('error', 'error', $f['outcome']);

    $html = '<div class="section-head" style="margin-top:30px;"><h2>Activity' . ($total ? ' · ' . number_format($total) : '') . '</h2>'
        . '<a class="btn-link" href="' . bp_h(bp_link(['export' => 'csv', 'page' => null])) . '">Download CSV</a></div>'
        . '<form class="filters" method="get">'
        . ($forDevice ? '<input type="hidden" name="device" value="' . bp_h($f['device']) . '">' : '')
        . '<input class="search" type="search" name="q" value="' . bp_h($f['q']) . '" placeholder="Search activity…">'
        . '<select name="action">' . $actions . '</select>'
        . '<select name="outcome">' . $outcomes . '</select>'
        . '<button class="primary" type="submit">Filter</button>'
        . (($f['q'] !== '' || $f['action'] !== '' || $f['outcome'] !== '')
            ? '<a class="btn-link" href="' . bp_h($forDevice ? '?device=' . urlencode($f['device']) : '?') . '">Clear</a>' : '')
        . '</form>'
        . '<table><thead><tr><th>When (UTC)</th>' . ($forDevice ? '' : '<th>Computer</th>')
        . '<th>Action</th><th>Site</th><th>cPanel account</th><th>Result</th><th>Details</th><th>IP</th></tr></thead><tbody>';

    foreach ($events as $e) {
        $det = bp_detail($e['detail'] ?? null);
        $html .= '<tr><td><span class="muted">' . bp_h($e['at']) . '</span></td>';
        if (!$forDevice) {
            $html .= '<td><a href="?device=' . urlencode((string) $e['device_id']) . '">' . bp_h($e['hostname'] ?: $e['device_id'])
                . '</a><br><span class="muted">' . bp_h($e['os_user']) . '</span></td>';
        }
        $html .= '<td><strong>' . bp_h($e['action'] ?: $e['type']) . '</strong></td>'
            . '<td>' . bp_h($det['site']) . '</td>'
            . '<td><code>' . bp_h($det['who']) . '</code></td>'
            . '<td><span class="tag ' . ($e['outcome'] === 'error' ? 'error' : 'approved') . '">' . bp_h($e['outcome'] ?: '—') . '</span></td>'
            . '<td class="muted">' . bp_h($det['extra']) . '</td>'
            . '<td><code>' . bp_h($e['ip']) . '</code></td></tr>';
    }
    if (!$events) {
        $html .= '<tr><td colspan="' . ($forDevice ? 7 : 8) . '" class="empty">Nothing matches.</td></tr>';
    }
    $html .= '</tbody></table>';

    if ($pageCount > 1) {
        $html .= '<div class="pager">';
        $html .= $page > 1
            ? '<a class="btn-link" href="' . bp_h(bp_link(['page' => $page - 1])) . '">&larr; Newer</a>' : '<span></span>';
        $html .= '<span class="muted">Page ' . $page . ' of ' . $pageCount . '</span>';
        $html .= $page < $pageCount
            ? '<a class="btn-link" href="' . bp_h(bp_link(['page' => $page + 1])) . '">Older &rarr;</a>' : '<span></span>';
        $html .= '</div>';
    }
    return $html;
}

// --- Download the filtered activity as a spreadsheet
if ($authed && isset($_GET['export'])) {
    $filters = bp_filters();
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="brainpress-activity-' . gmdate('Ymd-His') . '.csv"');
    $out = fopen('php://output', 'w');
    fputcsv($out, ['When (UTC)', 'Computer', 'Windows user', 'Action', 'Result', 'Site', 'cPanel account', 'Details', 'IP']);
    $offset = 0;
    do {
        $rows = bp_events($filters, 500, $offset);
        foreach ($rows as $e) {
            $det = bp_detail($e['detail'] ?? null);
            fputcsv($out, [
                $e['at'], $e['hostname'] ?: $e['device_id'], $e['os_user'],
                $e['action'] ?: $e['type'], $e['outcome'], $det['site'], $det['who'], $det['extra'], $e['ip'],
            ]);
        }
        $offset += 500;
    } while (count($rows) === 500);
    fclose($out);
    exit;
}

if ($authed) {
    $csrf = $_SESSION['bp_csrf'];
    $filters = bp_filters();
    $actionOptions = bp_db()->query('SELECT DISTINCT action FROM events WHERE action <> "" ORDER BY action')->fetchAll(PDO::FETCH_COLUMN);
    $device = $filters['device'] !== '' ? bp_device($filters['device']) : null;
    $perPage = 60;
    $page = max(1, (int) ($_GET['page'] ?? 1));

    if ($device) {
        // One computer: its own activity, counts and chart.
        $totalEvents = bp_events_count($filters);
        $pageCount = max(1, (int) ceil($totalEvents / $perPage));
        $page = min($page, $pageCount);
        $events = bp_events($filters, $perPage, ($page - 1) * $perPage);
        $daily = bp_daily($device['id']);
        $deviceErrors = bp_events_count(['device' => $device['id'], 'action' => '', 'outcome' => 'error', 'q' => '']);
        $deviceTotal = bp_events_count(['device' => $device['id'], 'action' => '', 'outcome' => '', 'q' => '']);
    } else {
        $devices = bp_db()->query('SELECT * FROM devices ORDER BY last_seen_at DESC, enrolled_at DESC')->fetchAll();
        $totalEvents = bp_events_count($filters);
        $pageCount = max(1, (int) ceil($totalEvents / $perPage));
        $page = min($page, $pageCount);
        $events = bp_events($filters, $perPage, ($page - 1) * $perPage);
        $counts = ['approved' => 0, 'pending' => 0, 'blocked' => 0];
        foreach ($devices as $d) {
            if (isset($counts[$d['status']])) {
                $counts[$d['status']]++;
            }
        }
        $today = gmdate('Y-m-d') . ' 00:00:00';
        $stmt = bp_db()->prepare('SELECT COUNT(*) FROM events WHERE at >= ?');
        $stmt->execute([$today]);
        $actionsToday = (int) $stmt->fetchColumn();
        $stmt = bp_db()->prepare('SELECT COUNT(*) FROM events WHERE outcome = "error" AND at >= ?');
        $stmt->execute([$today]);
        $errorsToday = (int) $stmt->fetchColumn();
    }
}
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brain Press — Company dashboard</title>
<style>
  :root { color-scheme: light dark;
    --fg:#0f1222; --muted:#6b7280; --faint:#9aa0aa; --bg:#f4f5f8; --card:#ffffff; --card2:#fbfbfd;
    --border:#e6e8ee; --border2:#eef0f4; --accent:#5E6AD2; --accent2:#7c5cff;
    --ok:#1a7f37; --warn:#b26a00; --bad:#c0362c; --shadow:0 1px 2px rgba(20,23,40,.04), 0 8px 24px rgba(20,23,40,.06); }
  @media (prefers-color-scheme: dark) { :root {
    --fg:#e8e8ea; --muted:#9aa0aa; --faint:#6a6f7a; --bg:#0b0b0f; --card:#161619; --card2:#141417;
    --border:#26262c; --border2:#202026; --shadow:0 1px 2px rgba(0,0,0,.3), 0 10px 30px rgba(0,0,0,.35); } }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
  a { color:inherit; text-decoration:none; }
  code { font-family:ui-monospace, "SF Mono", Consolas, monospace; font-size:12.5px; }
  .muted { color:var(--muted); }

  .topbar { position:sticky; top:0; z-index:10; display:flex; align-items:center; justify-content:space-between;
    padding:14px 24px; background:color-mix(in srgb, var(--card) 88%, transparent); backdrop-filter:blur(8px); border-bottom:1px solid var(--border); }
  .brand { display:flex; align-items:center; gap:11px; }
  .logo { width:30px; height:30px; border-radius:9px; background:linear-gradient(135deg, var(--accent), var(--accent2)); display:grid; place-items:center; color:#fff; font-weight:800; font-size:13px; letter-spacing:.02em; }
  .brand h1 { font-size:15px; margin:0; font-weight:650; }
  .brand small { display:block; color:var(--muted); font-size:11.5px; font-weight:500; }

  main { max-width:1180px; margin:0 auto; padding:22px 20px 72px; }

  .kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px,1fr)); gap:12px; margin-bottom:26px; }
  .kpi { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; box-shadow:var(--shadow); }
  .kpi .n { font-size:26px; font-weight:720; letter-spacing:-.02em; }
  .kpi .l { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; margin-top:2px; }
  .kpi.ok .n { color:var(--ok); } .kpi.warn .n { color:var(--warn); } .kpi.bad .n { color:var(--bad); }

  .section-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 2px 12px; }
  .section-head h2 { font-size:13px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); margin:0; }
  .search { padding:8px 12px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--fg); font:inherit; min-width:210px; }
  .search:focus { outline:2px solid color-mix(in srgb, var(--accent) 40%, transparent); outline-offset:1px; }

  .cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(340px,1fr)); gap:14px; }
  .device { background:var(--card); border:1px solid var(--border); border-radius:16px; box-shadow:var(--shadow); overflow:hidden; }
  .device.is-blocked { border-color:color-mix(in srgb, var(--bad) 40%, var(--border)); }
  .device.is-pending { border-color:color-mix(in srgb, var(--warn) 40%, var(--border)); }
  .d-top { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:15px 16px 10px; }
  .d-name { font-weight:650; font-size:15px; }
  .d-sub { color:var(--muted); font-size:12px; margin-top:1px; }
  .d-meta { display:flex; flex-wrap:wrap; gap:6px 16px; padding:0 16px 12px; color:var(--muted); font-size:12.5px; }
  .d-meta b { color:var(--fg); font-weight:600; }
  .d-inv { border-top:1px solid var(--border2); padding:12px 16px; background:var(--card2); }
  .inv-h { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--faint); margin-bottom:6px; }
  .inv-h:not(:first-child) { margin-top:12px; }
  .chips { display:flex; flex-wrap:wrap; gap:6px; }
  .chip { display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border-radius:20px; background:color-mix(in srgb, var(--fg) 5%, transparent); border:1px solid var(--border2); font-size:12px; }
  .chip .auth { font-size:10.5px; color:var(--muted); background:color-mix(in srgb, var(--accent) 12%, transparent); padding:1px 6px; border-radius:10px; }
  .dot { width:7px; height:7px; border-radius:50%; background:var(--faint); display:inline-block; }
  .dot.on { background:var(--ok); }
  .d-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; padding:12px 16px; border-top:1px solid var(--border2); }

  .tag { display:inline-block; padding:3px 10px; border-radius:20px; font-size:11.5px; font-weight:650; text-transform:capitalize; }
  .pending { background:color-mix(in srgb, var(--warn) 16%, transparent); color:var(--warn); }
  .approved { background:color-mix(in srgb, var(--ok) 16%, transparent); color:var(--ok); }
  .blocked { background:color-mix(in srgb, var(--bad) 16%, transparent); color:var(--bad); }
  .error { background:color-mix(in srgb, var(--bad) 16%, transparent); color:var(--bad); }

  button, .btn { font:inherit; font-size:13px; padding:6px 12px; border-radius:9px; border:1px solid var(--border); background:var(--card); color:var(--fg); cursor:pointer; transition:background .12s, border-color .12s; }
  button:hover { background:color-mix(in srgb, var(--fg) 5%, var(--card)); }
  button.primary { background:var(--accent); color:#fff; border-color:transparent; }
  button.primary:hover { background:color-mix(in srgb, var(--accent) 88%, #000); }
  button.danger { background:transparent; color:var(--bad); border-color:color-mix(in srgb, var(--bad) 40%, var(--border)); }
  button.danger:hover { background:color-mix(in srgb, var(--bad) 12%, transparent); }
  button.sm { padding:5px 10px; font-size:12px; }
  form.inline { display:inline; margin:0; }

  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:14px; overflow:hidden; box-shadow:var(--shadow); }
  th, td { text-align:left; padding:10px 13px; border-bottom:1px solid var(--border2); vertical-align:middle; }
  th { font-size:11.5px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); background:var(--card2); position:sticky; top:57px; }
  tbody tr:last-child td { border-bottom:none; }
  tbody tr:hover { background:color-mix(in srgb, var(--fg) 2.5%, transparent); }
  .empty { text-align:center; color:var(--muted); padding:30px; }

  .login-wrap { min-height:100vh; display:grid; place-items:center; padding:20px; }
  .login { width:100%; max-width:340px; background:var(--card); border:1px solid var(--border); border-radius:18px; padding:28px 26px; box-shadow:var(--shadow); }
  .login .brand { justify-content:center; margin-bottom:6px; }
  .login p.sub { color:var(--muted); text-align:center; margin:0 0 18px; font-size:13px; }
  .login input { width:100%; padding:11px 13px; border-radius:11px; border:1px solid var(--border); background:var(--bg); color:var(--fg); margin:4px 0 14px; font:inherit; }
  .err { background:color-mix(in srgb, var(--bad) 14%, transparent); color:var(--bad); padding:9px 12px; border-radius:10px; font-size:13px; margin-bottom:14px; }
  /* A device card opens that computer's own page */
  .d-open { display:block; color:inherit; }
  .device:hover { border-color:color-mix(in srgb, var(--accent) 45%, var(--border)); }
  .d-open-hint { margin-top:10px; font-size:12px; color:var(--accent); opacity:0; transition:opacity .12s; }
  .device:hover .d-open-hint { opacity:1; }
  .spacer { flex:1; }

  /* One computer's page */
  .back { display:inline-block; color:var(--muted); font-size:13px; margin-bottom:14px; }
  .back:hover { color:var(--fg); }
  .d-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap;
    background:var(--card); border:1px solid var(--border); border-radius:16px; padding:16px 18px; box-shadow:var(--shadow); margin-bottom:18px; }
  .d-title { font-size:19px; margin:0 0 4px; display:flex; align-items:center; gap:10px; }
  .d-head .muted { font-size:12.5px; }
  .d-head-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; max-width:100%; }

  .chart { display:flex; align-items:flex-end; gap:6px; height:140px; background:var(--card); border:1px solid var(--border);
    border-radius:14px; padding:14px 16px 8px; box-shadow:var(--shadow); margin-bottom:22px; }
  .bar-wrap { flex:1; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; height:100%; gap:6px; }
  .bar-stack { width:100%; max-width:34px; border-radius:5px 5px 2px 2px; background:var(--accent);
    display:flex; flex-direction:column; justify-content:flex-end; min-height:2px; }
  .bar-err { width:100%; background:var(--bad); border-radius:3px 3px 2px 2px; }
  .bar-label { font-size:10.5px; color:var(--faint); }

  .inv-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px,1fr)); gap:14px; margin-bottom:8px; }
  .panel { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; box-shadow:var(--shadow); }

  .filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; align-items:center; }
  .filters select { font:inherit; padding:8px 11px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--fg); }
  .btn-link { font-size:13px; color:var(--accent); padding:7px 10px; border-radius:9px; }
  .btn-link:hover { background:color-mix(in srgb, var(--accent) 12%, transparent); }
  .pager { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:12px; }

  @media (max-width:520px){ th { top:53px; } .topbar { padding:12px 16px; } main { padding:18px 14px 60px; } .chart { height:110px; } }
</style>
</head>
<body>
<?php if (!$authed): ?>
  <div class="login-wrap">
    <form class="login" method="post">
      <div class="brand"><span class="logo">BP</span><div><h1>Brain Press</h1><small>Company dashboard</small></div></div>
      <p class="sub">Sign in to manage your team's computers.</p>
      <?php if (!empty($loginError)): ?><div class="err"><?= bp_h($loginError) ?></div><?php endif; ?>
      <input type="password" name="password" placeholder="Dashboard password" autofocus>
      <button class="primary" type="submit" style="width:100%">Sign in</button>
    </form>
  </div>
<?php else: ?>
  <div class="topbar">
    <a class="brand" href="?"><span class="logo">BP</span><div><h1>Brain Press</h1><small>Company dashboard</small></div></a>
    <a href="?logout=1"><button type="button">Sign out</button></a>
  </div>
<?php if ($device): ?>
  <main>
    <a class="back" href="?">&larr; All computers</a>
    <div class="d-head">
      <div>
        <h2 class="d-title"><?= bp_h($device['hostname'] ?: 'Unknown computer') ?> <span class="tag <?= bp_h($device['status']) ?>"><?= bp_h($device['status']) ?></span></h2>
        <div class="muted"><?= bp_h($device['platform']) ?> · Windows user <strong><?= bp_h($device['os_user']) ?></strong> · v<?= bp_h($device['app_version']) ?></div>
        <div class="muted">Last seen <strong title="<?= bp_h($device['last_seen_at']) ?> UTC"><?= bp_h(bp_ago($device['last_seen_at'])) ?></strong> from <code><?= bp_h($device['last_ip']) ?></code> · enrolled <?= bp_h($device['enrolled_at']) ?> UTC</div>
      </div>
      <div class="d-head-actions"><?= bp_device_actions($device, $csrf) ?></div>
    </div>

    <div class="kpis">
      <div class="kpi"><div class="n"><?= $deviceTotal ?></div><div class="l">Actions logged</div></div>
      <div class="kpi<?= $deviceErrors ? ' bad' : '' ?>"><div class="n"><?= $deviceErrors ?></div><div class="l">Errors</div></div>
      <div class="kpi"><div class="n"><?= array_sum(array_column($daily, 'total')) ?></div><div class="l">Last 14 days</div></div>
      <div class="kpi"><div class="n"><?= count(bp_list($device['accounts'] ?? null)) ?></div><div class="l">cPanel accounts</div></div>
      <div class="kpi"><div class="n"><?= count(bp_list($device['sites'] ?? null)) ?></div><div class="l">Local sites</div></div>
    </div>

    <div class="section-head"><h2>Activity per day (last 14 days, UTC)</h2></div>
    <div class="chart">
      <?php $peak = max(1, max(array_column($daily, 'total'))); foreach ($daily as $day): ?>
        <div class="bar-wrap" title="<?= bp_h($day['day']) ?>: <?= $day['total'] ?> action(s)<?= $day['errors'] ? ', ' . $day['errors'] . ' error(s)' : '' ?>">
          <div class="bar-stack" style="height:<?= $day['total'] ? max(4, (int) round($day['total'] / $peak * 100)) : 2 ?>%">
            <?php if ($day['errors']): ?><div class="bar-err" style="height:<?= (int) round($day['errors'] / max(1, $day['total']) * 100) ?>%"></div><?php endif; ?>
          </div>
          <span class="bar-label"><?= bp_h(substr($day['day'], 8)) ?></span>
        </div>
      <?php endforeach; ?>
    </div>

    <div class="inv-grid">
      <div class="panel">
        <div class="inv-h">cPanel accounts</div>
        <?php $accounts = bp_list($device['accounts'] ?? null); if ($accounts): ?><div class="chips">
          <?php foreach ($accounts as $a): ?><span class="chip"><code><?= bp_h(($a['username'] ?? '') . '@' . ($a['host'] ?? '')) ?></code><span class="auth"><?= bp_h(bp_auth_label($a['authType'] ?? '')) ?></span></span><?php endforeach; ?>
        </div><?php else: ?><span class="muted">none</span><?php endif; ?>
      </div>
      <div class="panel">
        <div class="inv-h">Local sites</div>
        <?php $sites = bp_list($device['sites'] ?? null); if ($sites): ?><div class="chips">
          <?php foreach ($sites as $s): ?><span class="chip"><span class="dot<?= !empty($s['running']) ? ' on' : '' ?>"></span><?= bp_h($s['name'] ?? '') ?><?php if (!empty($s['host'])): ?><span class="auth"><?= bp_h($s['host']) ?></span><?php endif; ?></span><?php endforeach; ?>
        </div><?php else: ?><span class="muted">none</span><?php endif; ?>
      </div>
    </div>

    <?= bp_activity_section($events, $filters, $actionOptions, $totalEvents, $page, $pageCount, true) ?>
  </main>
<?php else: ?>
  <main>
    <div class="kpis">
      <div class="kpi"><div class="n"><?= count($devices) ?></div><div class="l">Computers</div></div>
      <div class="kpi ok"><div class="n"><?= $counts['approved'] ?></div><div class="l">Approved</div></div>
      <div class="kpi warn"><div class="n"><?= $counts['pending'] ?></div><div class="l">Pending</div></div>
      <div class="kpi bad"><div class="n"><?= $counts['blocked'] ?></div><div class="l">Blocked</div></div>
      <div class="kpi"><div class="n"><?= $actionsToday ?></div><div class="l">Actions today</div></div>
      <div class="kpi<?= $errorsToday ? ' bad' : '' ?>"><div class="n"><?= $errorsToday ?></div><div class="l">Errors today</div></div>
    </div>

    <div class="section-head">
      <h2>Computers</h2>
      <input class="search" id="device-search" type="search" placeholder="Search computers, users, accounts…" oninput="bpFilter('device-search','.device')">
    </div>
    <div class="cards" id="devices">
      <?php foreach ($devices as $d): $accounts = bp_list($d['accounts'] ?? null); $sites = bp_list($d['sites'] ?? null);
        $search = strtolower(implode(' ', array_filter([$d['hostname'], $d['os_user'], $d['platform'], $d['last_ip'], $d['app_version'],
          implode(' ', array_map(fn($a) => ($a['username'] ?? '') . '@' . ($a['host'] ?? ''), $accounts)),
          implode(' ', array_map(fn($s) => $s['name'] ?? '', $sites))]))); ?>
      <div class="device is-<?= bp_h($d['status']) ?>" data-search="<?= bp_h($search) ?>">
        <a class="d-open" href="?device=<?= urlencode($d['id']) ?>" title="Open this computer's activity">
        <div class="d-top">
          <div><div class="d-name"><?= bp_h($d['hostname'] ?: 'Unknown computer') ?></div><div class="d-sub"><?= bp_h($d['platform']) ?></div></div>
          <span class="tag <?= bp_h($d['status']) ?>"><?= bp_h($d['status']) ?></span>
        </div>
        <div class="d-meta">
          <span>User <b><?= bp_h($d['os_user']) ?></b></span>
          <span>v<b><?= bp_h($d['app_version']) ?></b></span>
          <span>Seen <b title="<?= bp_h($d['last_seen_at']) ?> UTC"><?= bp_h(bp_ago($d['last_seen_at'])) ?></b></span>
          <span>IP <b><code><?= bp_h($d['last_ip']) ?></code></b></span>
        </div>
        <div class="d-inv">
          <div class="inv-h">cPanel accounts (<?= count($accounts) ?>)</div>
          <?php if ($accounts): ?><div class="chips">
            <?php foreach ($accounts as $a): ?><span class="chip"><code><?= bp_h(($a['username'] ?? '') . '@' . ($a['host'] ?? '')) ?></code><span class="auth"><?= bp_h(bp_auth_label($a['authType'] ?? '')) ?></span></span><?php endforeach; ?>
          </div><?php else: ?><span class="muted">none</span><?php endif; ?>
          <div class="inv-h">Local sites (<?= count($sites) ?>)</div>
          <?php if ($sites): ?><div class="chips">
            <?php foreach ($sites as $s): ?><span class="chip"><span class="dot<?= !empty($s['running']) ? ' on' : '' ?>"></span><?= bp_h($s['name'] ?? '') ?></span><?php endforeach; ?>
          </div><?php else: ?><span class="muted">none</span><?php endif; ?>
          <div class="d-open-hint">View activity &rarr;</div>
        </div>
        </a>
        <div class="d-actions"><?= bp_device_actions($d, $csrf) ?></div>
      </div>
      <?php endforeach; ?>
      <?php if (!$devices): ?><div class="empty">No computers have registered yet.</div><?php endif; ?>
    </div>

    <?= bp_activity_section($events, $filters, $actionOptions, $totalEvents, $page, $pageCount, false) ?>
  </main>
<?php endif; ?>
  <script>
    function bpFilter(inputId, selector) {
      var q = (document.getElementById(inputId).value || '').toLowerCase().trim();
      document.querySelectorAll(selector).forEach(function (el) {
        el.style.display = !q || (el.getAttribute('data-search') || '').indexOf(q) !== -1 ? '' : 'none';
      });
    }
  </script>
<?php endif; ?>
</body>
</html>
