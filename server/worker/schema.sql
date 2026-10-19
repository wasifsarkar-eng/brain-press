-- Brain Press company control, stored in Cloudflare D1 (SQLite).
-- The same two tables the PHP version uses, so the dashboard and the app
-- behave identically on either backend.

CREATE TABLE IF NOT EXISTS devices (
  id                   TEXT PRIMARY KEY,
  secret               TEXT NOT NULL,
  hostname             TEXT NOT NULL DEFAULT '',
  os_user              TEXT NOT NULL DEFAULT '',
  platform             TEXT NOT NULL DEFAULT '',
  app_version          TEXT NOT NULL DEFAULT '',
  status               TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | blocked
  enrolled_at          TEXT NOT NULL,
  last_seen_at         TEXT,
  last_ip              TEXT NOT NULL DEFAULT '',
  accounts             TEXT,                              -- JSON: cPanel accounts on that computer
  sites                TEXT,                              -- JSON: local sites on that computer
  pending_command      TEXT NOT NULL DEFAULT '',          -- '' | wipe
  command_requested_at TEXT,
  command_done_at      TEXT
);

CREATE INDEX IF NOT EXISTS devices_status ON devices (status);
CREATE INDEX IF NOT EXISTS devices_last_seen ON devices (last_seen_at);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_uid   TEXT NOT NULL,
  device_id   TEXT NOT NULL,
  at          TEXT NOT NULL,
  received_at TEXT NOT NULL,
  ip          TEXT NOT NULL DEFAULT '',
  type        TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL DEFAULT '',
  outcome     TEXT NOT NULL DEFAULT '',
  detail      TEXT
);

-- The app resends an event until it is confirmed, so the same one must only be
-- stored once.
CREATE UNIQUE INDEX IF NOT EXISTS events_unique ON events (device_id, event_uid);
CREATE INDEX IF NOT EXISTS events_device ON events (device_id, id DESC);
CREATE INDEX IF NOT EXISTS events_at ON events (at);
