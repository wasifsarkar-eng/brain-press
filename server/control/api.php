<?php
// Brain Press company control API. The desktop app talks to this file:
//   POST api.php/enroll      register a new computer (needs the enrollment key)
//   POST api.php/heartbeat   report in and read this computer's approval
//   POST api.php/events      deliver queued audit events
//
// Point the app's control.config.json "url" at the folder holding this file,
// e.g. https://yourdomain.com/brainpress  (so it calls .../brainpress/api.php
// via the rewrite below, or .../brainpress/api.php/enroll directly).
declare(strict_types=1);

require __DIR__ . '/lib.php';
bp_migrate();

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    bp_send(['error' => 'POST only.'], 405);
}

// The action is the last path segment: api.php/enroll -> "enroll".
$path = $_SERVER['PATH_INFO'] ?? '';
$action = trim((string) $path, '/');
if ($action === '') {
    $action = (string) ($_GET['action'] ?? '');
}

[$input, $rawBody] = bp_json_input();
$now = gmdate('Y-m-d H:i:s');
$ip = bp_client_ip();

function bp_device_public(array $device): array
{
    return [
        'deviceId' => $device['id'],
        'approval' => $device['status'],
        'command' => $device['pending_command'] ?? '',
    ];
}

if ($action === 'enroll') {
    $config = bp_config();
    $key = (string) ($input['enrollmentKey'] ?? '');
    if (!hash_equals($config['enrollment_key'], $key)) {
        bp_send(['error' => 'Wrong enrollment key.'], 403);
    }
    $secret = (string) ($input['deviceSecret'] ?? '');
    if (strlen($secret) < 32) {
        bp_send(['error' => 'A device secret is required.'], 400);
    }
    $device = $input['device'] ?? [];
    $id = bin2hex(random_bytes(12));
    // New computers are approved by default and can work immediately; set
    // auto_approve to false in config.php to require manual approval instead.
    // Either way, every computer is listed and can be blocked from the dashboard.
    $status = (array_key_exists('auto_approve', $config) && $config['auto_approve'] === false) ? 'pending' : 'approved';
    $stmt = bp_db()->prepare(
        'INSERT INTO devices (id, secret, hostname, os_user, platform, app_version, status, enrolled_at, last_seen_at, last_ip, accounts, sites)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $stmt->execute([
        $id,
        $secret,
        substr((string) ($device['hostname'] ?? ''), 0, 190),
        substr((string) ($device['osUser'] ?? ''), 0, 190),
        substr((string) ($device['platform'] ?? ''), 0, 190),
        substr((string) ($device['appVersion'] ?? ''), 0, 40),
        $status,
        $now,
        $now,
        $ip,
        bp_inventory_json($device['accounts'] ?? null),
        bp_inventory_json($device['sites'] ?? null),
    ]);
    // Record the enrollment itself as the first audit event.
    bp_db()->prepare(
        'INSERT INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
         VALUES (?, ?, ?, ?, ?, "enroll", "enroll", "ok", ?)'
    )->execute([bin2hex(random_bytes(12)), $id, $now, $now, $ip, json_encode($device)]);

    bp_send(['deviceId' => $id, 'approval' => $status]);
}

// Every other action is signed by an enrolled device.
$deviceId = $_SERVER['HTTP_X_BRAINPRESS_DEVICE'] ?? '';
$device = bp_verify_signature((string) $deviceId, $rawBody);

if ($action === 'heartbeat') {
    $info = $input['device'] ?? [];
    bp_db()->prepare(
        'UPDATE devices SET last_seen_at = ?, last_ip = ?, hostname = ?, os_user = ?, platform = ?, app_version = ?, accounts = ?, sites = ? WHERE id = ?'
    )->execute([
        $now,
        $ip,
        substr((string) ($info['hostname'] ?? $device['hostname']), 0, 190),
        substr((string) ($info['osUser'] ?? $device['os_user']), 0, 190),
        substr((string) ($info['platform'] ?? $device['platform']), 0, 190),
        substr((string) ($info['appVersion'] ?? $device['app_version']), 0, 40),
        bp_inventory_json($info['accounts'] ?? null),
        bp_inventory_json($info['sites'] ?? null),
        $device['id'],
    ]);
    bp_send(bp_device_public($device));
}

if ($action === 'events') {
    $events = is_array($input['events'] ?? null) ? $input['events'] : [];
    // Ignore duplicates: the app re-sends until the dashboard confirms, so an
    // event already stored is silently accepted.
    $insert = bp_db()->prepare(
        'INSERT IGNORE INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    foreach ($events as $event) {
        if (!is_array($event)) {
            continue;
        }
        $detail = $event['detail'] ?? null;
        if (isset($event['message'])) {
            $detail = is_array($detail) ? $detail : [];
            $detail['message'] = $event['message'];
        }
        $insert->execute([
            substr((string) ($event['id'] ?? bin2hex(random_bytes(12))), 0, 32),
            $device['id'],
            bp_sql_time((string) ($event['at'] ?? '')) ?: $now,
            $now,
            $ip,
            substr((string) ($event['type'] ?? ''), 0, 40),
            substr((string) ($event['action'] ?? ''), 0, 40),
            substr((string) ($event['outcome'] ?? ''), 0, 20),
            $detail === null ? null : json_encode($detail),
        ]);
    }
    bp_db()->prepare('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?')->execute([$now, $ip, $device['id']]);
    bp_send(bp_device_public($device));
}

if ($action === 'command-done') {
    $command = substr((string) ($input['command'] ?? ''), 0, 20);
    // Clear the command only if it still matches what the device was told to do.
    bp_db()->prepare(
        'UPDATE devices SET pending_command = "", command_done_at = ? WHERE id = ? AND pending_command = ?'
    )->execute([$now, $device['id'], $command]);
    bp_db()->prepare(
        'INSERT IGNORE INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
         VALUES (?, ?, ?, ?, ?, "command", ?, "ok", NULL)'
    )->execute([bin2hex(random_bytes(12)), $device['id'], $now, $now, $ip, $command]);
    bp_send(bp_device_public($device));
}

bp_send(['error' => 'Unknown action.'], 404);

function bp_sql_time(string $iso): ?string
{
    $ts = strtotime($iso);
    return $ts ? gmdate('Y-m-d H:i:s', $ts) : null;
}

// Re-encodes an inventory list (accounts or sites) as compact JSON for storage,
// or null when the app did not send one. Capped so a huge list cannot bloat a row.
function bp_inventory_json($value): ?string
{
    if (!is_array($value)) {
        return null;
    }
    return substr((string) json_encode(array_values($value)), 0, 60000);
}
