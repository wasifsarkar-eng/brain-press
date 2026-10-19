<?php
// Shared helpers for the Brain Press company control endpoint and dashboard.
declare(strict_types=1);

function bp_config(): array
{
    static $config = null;
    if ($config === null) {
        $path = __DIR__ . '/config.php';
        if (!is_file($path)) {
            http_response_code(500);
            exit('Brain Press control is not configured. Copy config.example.php to config.php.');
        }
        $config = require $path;
    }
    return $config;
}

function bp_db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $db = bp_config()['db'];
        // 'port' is optional; most cPanel hosts use the default.
        $port = !empty($db['port']) ? ';port=' . (int) $db['port'] : '';
        $dsn = "mysql:host={$db['host']}{$port};dbname={$db['name']};charset=utf8mb4";
        $pdo = new PDO($dsn, $db['user'], $db['pass'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    }
    return $pdo;
}

// Creates the tables on first use, so there is no separate install step.
function bp_migrate(): void
{
    bp_db()->exec(
        'CREATE TABLE IF NOT EXISTS devices (
            id VARCHAR(32) PRIMARY KEY,
            secret VARCHAR(128) NOT NULL,
            hostname VARCHAR(190) NOT NULL DEFAULT "",
            os_user VARCHAR(190) NOT NULL DEFAULT "",
            platform VARCHAR(190) NOT NULL DEFAULT "",
            app_version VARCHAR(40) NOT NULL DEFAULT "",
            status ENUM("pending","approved","blocked") NOT NULL DEFAULT "pending",
            enrolled_at DATETIME NOT NULL,
            last_seen_at DATETIME NULL,
            last_ip VARCHAR(45) NOT NULL DEFAULT "",
            accounts MEDIUMTEXT NULL,
            sites MEDIUMTEXT NULL,
            INDEX (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    // Add the inventory columns to tables created before this version.
    bp_add_column('devices', 'accounts', 'MEDIUMTEXT NULL');
    bp_add_column('devices', 'sites', 'MEDIUMTEXT NULL');
    // A pending remote command for the device (empty = none), and its timing.
    bp_add_column('devices', 'pending_command', 'VARCHAR(20) NOT NULL DEFAULT ""');
    bp_add_column('devices', 'command_requested_at', 'DATETIME NULL');
    bp_add_column('devices', 'command_done_at', 'DATETIME NULL');
    bp_db()->exec(
        'CREATE TABLE IF NOT EXISTS events (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            event_uid VARCHAR(32) NOT NULL,
            device_id VARCHAR(32) NOT NULL,
            at DATETIME NOT NULL,
            received_at DATETIME NOT NULL,
            ip VARCHAR(45) NOT NULL DEFAULT "",
            type VARCHAR(40) NOT NULL DEFAULT "",
            action VARCHAR(40) NOT NULL DEFAULT "",
            outcome VARCHAR(20) NOT NULL DEFAULT "",
            detail TEXT NULL,
            UNIQUE KEY uniq_event (device_id, event_uid),
            INDEX (device_id),
            INDEX (at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
}

// Adds a column only when it does not already exist, so upgrades are safe to
// run on every request.
function bp_add_column(string $table, string $column, string $definition): void
{
    $stmt = bp_db()->prepare(
        'SELECT COUNT(*) FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?'
    );
    $stmt->execute([$table, $column]);
    if ((int) $stmt->fetchColumn() === 0) {
        bp_db()->exec("ALTER TABLE `$table` ADD COLUMN `$column` $definition");
    }
}

function bp_client_ip(): string
{
    // Hostinger sits behind a proxy; prefer the forwarded client address.
    foreach (['HTTP_CF_CONNECTING_IP', 'HTTP_X_FORWARDED_FOR', 'REMOTE_ADDR'] as $key) {
        if (!empty($_SERVER[$key])) {
            $value = explode(',', $_SERVER[$key])[0];
            return substr(trim($value), 0, 45);
        }
    }
    return '';
}

function bp_json_input(): array
{
    $raw = file_get_contents('php://input') ?: '';
    $data = json_decode($raw, true);
    return [is_array($data) ? $data : [], $raw];
}

function bp_send(array $payload, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json');
    echo json_encode($payload);
    exit;
}

// Confirms the request was signed with the device's secret (HMAC-SHA256 over
// the exact request body), so only the enrolled computer can report as itself.
function bp_verify_signature(string $deviceId, string $body): array
{
    $stmt = bp_db()->prepare('SELECT * FROM devices WHERE id = ?');
    $stmt->execute([$deviceId]);
    $device = $stmt->fetch();
    if (!$device) {
        bp_send(['error' => 'Unknown device.'], 403);
    }
    $signature = $_SERVER['HTTP_X_BRAINPRESS_SIGNATURE'] ?? '';
    $expected = hash_hmac('sha256', $body, $device['secret']);
    if (!hash_equals($expected, $signature)) {
        bp_send(['error' => 'Bad signature.'], 403);
    }
    return $device;
}
