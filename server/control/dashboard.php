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

if ($authed) {
    $devices = bp_db()->query('SELECT * FROM devices ORDER BY last_seen_at DESC, enrolled_at DESC')->fetchAll();
    $events = bp_db()->query('SELECT e.*, d.hostname, d.os_user FROM events e LEFT JOIN devices d ON d.id = e.device_id ORDER BY e.id DESC LIMIT 300')->fetchAll();
    $csrf = $_SESSION['bp_csrf'];
}
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brain Press — Company dashboard</title>
<style>
  :root { color-scheme: light dark; --fg:#111; --muted:#666; --bg:#f6f7f9; --card:#fff; --border:#e2e4e8; --accent:#5E6AD2; --ok:#1a7f37; --warn:#b26a00; --bad:#c0362c; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8e8ea; --muted:#9aa0aa; --bg:#0c0c0f; --card:#17171b; --border:#26262c; } }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; color:var(--fg); background:var(--bg); }
  header { display:flex; align-items:center; justify-content:space-between; padding:16px 24px; border-bottom:1px solid var(--border); background:var(--card); }
  h1 { font-size:16px; margin:0; }
  main { max-width:1100px; margin:0 auto; padding:24px 16px 64px; }
  h2 { font-size:14px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:28px 0 10px; }
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--border); vertical-align:top; }
  th { font-size:12px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted); }
  tr:last-child td { border-bottom:none; }
  .tag { display:inline-block; padding:2px 8px; border-radius:20px; font-size:12px; font-weight:600; }
  .pending { background:color-mix(in srgb, var(--warn) 18%, transparent); color:var(--warn); }
  .approved { background:color-mix(in srgb, var(--ok) 18%, transparent); color:var(--ok); }
  .blocked { background:color-mix(in srgb, var(--bad) 18%, transparent); color:var(--bad); }
  .error { background:color-mix(in srgb, var(--bad) 18%, transparent); color:var(--bad); }
  button { font:inherit; padding:5px 10px; border-radius:7px; border:1px solid var(--border); background:var(--bg); color:var(--fg); cursor:pointer; }
  button.primary { background:var(--accent); color:#fff; border-color:transparent; }
  button.danger { background:var(--bad); color:#fff; border-color:transparent; }
  form.inline { display:inline; }
  .muted { color:var(--muted); }
  .login { max-width:320px; margin:12vh auto; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:24px; }
  .login input { width:100%; padding:9px 11px; border-radius:8px; border:1px solid var(--border); background:var(--bg); color:var(--fg); margin:8px 0 14px; }
  code { font-family:ui-monospace, Consolas, monospace; font-size:12.5px; }
  tr.sub td { background:color-mix(in srgb, var(--fg) 4%, transparent); padding-top:4px; padding-bottom:12px; }
  .inv { display:flex; gap:40px; flex-wrap:wrap; }
  .inv-h { font-size:12px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted); }
  .inv ul { margin:6px 0 0; padding-left:18px; }
  .inv li { margin:2px 0; }
</style>
</head>
<body>
<?php if (!$authed): ?>
  <form class="login" method="post">
    <h1>Brain Press dashboard</h1>
    <?php if (!empty($loginError)): ?><p class="error" style="padding:8px;border-radius:7px;"><?= bp_h($loginError) ?></p><?php endif; ?>
    <label>Password<input type="password" name="password" autofocus></label>
    <button class="primary" type="submit" style="width:100%">Sign in</button>
  </form>
<?php else: ?>
  <header>
    <h1>Brain Press — Company dashboard</h1>
    <a href="?logout=1"><button>Sign out</button></a>
  </header>
  <main>
    <h2>Computers (<?= count($devices) ?>)</h2>
    <table>
      <tr><th>Computer</th><th>Windows user</th><th>Version</th><th>Status</th><th>Last seen</th><th>Last IP</th><th>Action</th></tr>
      <?php foreach ($devices as $d): ?>
      <tr>
        <td><strong><?= bp_h($d['hostname']) ?></strong><br><span class="muted"><?= bp_h($d['platform']) ?></span></td>
        <td><?= bp_h($d['os_user']) ?></td>
        <td><?= bp_h($d['app_version']) ?></td>
        <td><span class="tag <?= bp_h($d['status']) ?>"><?= bp_h($d['status']) ?></span></td>
        <td><?= bp_h($d['last_seen_at']) ?> <span class="muted">UTC</span></td>
        <td><code><?= bp_h($d['last_ip']) ?></code></td>
        <td>
          <?php foreach ([['approved','Approve','primary'],['blocked','Block',''],['pending','Reset','']] as [$status,$label,$cls]):
                if ($d['status'] === $status) continue; ?>
            <form class="inline" method="post">
              <input type="hidden" name="csrf" value="<?= bp_h($csrf) ?>">
              <input type="hidden" name="device_id" value="<?= bp_h($d['id']) ?>">
              <input type="hidden" name="set_status" value="<?= $status ?>">
              <button class="<?= $cls ?>" type="submit"><?= $label ?></button>
            </form>
          <?php endforeach; ?>
          <?php if (($d['pending_command'] ?? '') === 'wipe'): ?>
            <span class="tag blocked" title="Requested <?= bp_h($d['command_requested_at'] ?? '') ?> UTC">wipe pending…</span>
            <form class="inline" method="post">
              <input type="hidden" name="csrf" value="<?= bp_h($csrf) ?>">
              <input type="hidden" name="device_id" value="<?= bp_h($d['id']) ?>">
              <input type="hidden" name="wipe" value="cancel">
              <button type="submit">Cancel wipe</button>
            </form>
          <?php else: ?>
            <form class="inline" method="post" onsubmit="return confirm('Wipe ALL Brain Press data (accounts, saved passwords, local databases, backups and site folders) on <?= bp_h(addslashes($d['hostname'])) ?>? This cannot be undone. The employee\'s other files are not touched.');">
              <input type="hidden" name="csrf" value="<?= bp_h($csrf) ?>">
              <input type="hidden" name="device_id" value="<?= bp_h($d['id']) ?>">
              <input type="hidden" name="wipe" value="wipe">
              <button class="danger" type="submit">Wipe data</button>
            </form>
            <?php if (!empty($d['command_done_at'])): ?><span class="muted" title="<?= bp_h($d['command_done_at']) ?> UTC">wiped ✓</span><?php endif; ?>
          <?php endif; ?>
        </td>
      </tr>
      <?php $accounts = bp_list($d['accounts'] ?? null); $sites = bp_list($d['sites'] ?? null); ?>
      <tr class="sub"><td colspan="7">
        <div class="inv">
          <div>
            <span class="inv-h">cPanel accounts (<?= count($accounts) ?>)</span>
            <?php if ($accounts): ?><ul>
              <?php foreach ($accounts as $a): ?>
                <li><code><?= bp_h(($a['username'] ?? '') . '@' . ($a['host'] ?? '')) ?></code><?= !empty($a['port']) && $a['port'] != 22 ? bp_h(':' . $a['port']) : '' ?> <span class="muted"><?= bp_h($a['authType'] ?? '') ?></span></li>
              <?php endforeach; ?>
            </ul><?php else: ?><span class="muted">none</span><?php endif; ?>
          </div>
          <div>
            <span class="inv-h">Local sites (<?= count($sites) ?>)</span>
            <?php if ($sites): ?><ul>
              <?php foreach ($sites as $s): ?>
                <li><?= $s['running'] ? '🟢' : '⚪' ?> <strong><?= bp_h($s['name'] ?? '') ?></strong>
                  <?php if (!empty($s['host'])): ?><span class="muted">— <?= bp_h(($s['account'] ?? '') . '@' . $s['host'] . '/' . ($s['remotePath'] ?? '')) ?></span><?php endif; ?></li>
              <?php endforeach; ?>
            </ul><?php else: ?><span class="muted">none</span><?php endif; ?>
          </div>
        </div>
      </td></tr>
      <?php endforeach; ?>
      <?php if (!$devices): ?><tr><td colspan="7" class="muted">No computers have registered yet.</td></tr><?php endif; ?>
    </table>

    <h2>Recent activity</h2>
    <table>
      <tr><th>When (UTC)</th><th>Computer</th><th>Action</th><th>Site</th><th>cPanel account</th><th>Result</th><th>Details</th><th>IP</th></tr>
      <?php foreach ($events as $e): $det = bp_detail($e['detail'] ?? null); ?>
      <tr>
        <td><?= bp_h($e['at']) ?></td>
        <td><?= bp_h($e['hostname'] ?: $e['device_id']) ?><br><span class="muted"><?= bp_h($e['os_user']) ?></span></td>
        <td><?= bp_h($e['action'] ?: $e['type']) ?></td>
        <td><?= bp_h($det['site']) ?></td>
        <td><code><?= bp_h($det['who']) ?></code></td>
        <td><span class="tag <?= $e['outcome'] === 'error' ? 'error' : 'approved' ?>"><?= bp_h($e['outcome'] ?: '—') ?></span></td>
        <td class="muted"><?= bp_h($det['extra']) ?></td>
        <td><code><?= bp_h($e['ip']) ?></code></td>
      </tr>
      <?php endforeach; ?>
      <?php if (!$events): ?><tr><td colspan="8" class="muted">No activity yet.</td></tr><?php endif; ?>
    </table>
  </main>
<?php endif; ?>
</body>
</html>
