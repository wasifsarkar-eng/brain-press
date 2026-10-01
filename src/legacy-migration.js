const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Brain Press was called PressDock up to version 0.2.0. Its per-user data
// (cPanel accounts, encrypted secrets, local databases, backups) lives in
// %APPDATA%\PressDock. On the first start of Brain Press that folder is copied
// to the Brain Press folder. Chromium's "Local State" file travels with it,
// because it holds the key that encrypted the saved passwords. The copy must
// therefore run before Electron is ready, while nothing has opened the new folder.

const MARKER_FILE = 'migrated-from-pressdock.json';
const STATE_FILE = 'brainpress.json';
const LEGACY_STATE_FILE = 'pressdock.json';
const DATA_FOLDER = 'BrainPress';
const LEGACY_DATA_FOLDER = 'PressDock';
const NOTE_FILE = 'MOVED-TO-BRAIN-PRESS.txt';

// Chromium caches and temporary transfers are rebuilt on demand, so they are not copied.
const SKIPPED_TOP_LEVEL = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache',
  'ShaderCache', 'Shared Dictionary', 'blob_storage', 'Crashpad', 'Session Storage', NOTE_FILE
]);
const SKIPPED_IN_DATA_FOLDER = new Set(['cache']);

function legacyUserDataCandidates(appDataPath) {
  // The development build used the package name, the packaged build its product
  // name; on Windows both resolve to the same folder.
  return [path.join(appDataPath, 'PressDock'), path.join(appDataPath, 'pressdock')];
}

// Lists processes that still use the PressDock data folder: the PressDock app
// itself, or a MariaDB server it left running against the old data folder.
function findLegacyProcesses(legacyPath) {
  if (process.platform !== 'win32') return [];
  const script = "Get-CimInstance Win32_Process -Filter \"Name='PressDock.exe' OR Name='mariadbd.exe' OR Name='mysqld.exe'\" | ForEach-Object { $_.Name + \"`t\" + $_.ProcessId + \"`t\" + $_.CommandLine }";
  let output;
  try {
    output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  } catch {
    return [];
  }
  const dataPath = path.join(legacyPath, LEGACY_DATA_FOLDER).toLowerCase().replace(/\\/g, '/');
  return output.split(/\r?\n/).filter(Boolean).map((line) => {
    const [name, pid, commandLine = ''] = line.split('\t');
    return { name, pid: Number(pid), commandLine };
  }).filter((entry) => entry.name.toLowerCase() === 'pressdock.exe'
    || entry.commandLine.toLowerCase().replace(/\\/g, '/').includes(dataPath));
}

function rewriteMariaDbConfig(configPath, dataPath) {
  if (!fs.existsSync(configPath)) return false;
  const text = fs.readFileSync(configPath, 'utf8');
  const next = text.replace(/^datadir=.*$/m, () => `datadir=${dataPath.replace(/\\/g, '/')}`);
  if (next === text) return false;
  fs.writeFileSync(configPath, next);
  return true;
}

// Returns what happened: 'none' (no PressDock data), 'done' (migrated on an
// earlier start), 'skipped' (Brain Press already has its own data), 'in-use'
// (PressDock is still running; nothing was copied), or 'migrated'.
function migrateLegacyUserData({ legacyPaths, targetPath, findProcesses = findLegacyProcesses, now = () => new Date() }) {
  const legacyPath = legacyPaths.find((candidate) => fs.existsSync(path.join(candidate, LEGACY_STATE_FILE))
    || fs.existsSync(path.join(candidate, LEGACY_DATA_FOLDER)));
  if (!legacyPath) return { status: 'none' };
  if (path.resolve(legacyPath).toLowerCase() === path.resolve(targetPath).toLowerCase()) return { status: 'none' };
  if (fs.existsSync(path.join(targetPath, MARKER_FILE))) return { status: 'done', from: legacyPath };
  if (fs.existsSync(path.join(targetPath, STATE_FILE)) || fs.existsSync(path.join(targetPath, DATA_FOLDER))) {
    return { status: 'skipped', from: legacyPath };
  }
  const processes = findProcesses(legacyPath);
  if (processes.length) return { status: 'in-use', from: legacyPath, processes };

  fs.mkdirSync(targetPath, { recursive: true });
  const legacyData = path.join(legacyPath, LEGACY_DATA_FOLDER);
  for (const entry of fs.readdirSync(legacyPath, { withFileTypes: true })) {
    if (SKIPPED_TOP_LEVEL.has(entry.name) || entry.name === LEGACY_STATE_FILE) continue;
    const source = path.join(legacyPath, entry.name);
    if (entry.name === LEGACY_DATA_FOLDER && entry.isDirectory()) {
      const staging = path.join(targetPath, `${DATA_FOLDER}.migrating`);
      fs.rmSync(staging, { recursive: true, force: true });
      fs.cpSync(legacyData, staging, {
        recursive: true,
        filter: (file) => !SKIPPED_IN_DATA_FOLDER.has(path.relative(legacyData, file).split(path.sep)[0])
      });
      fs.renameSync(staging, path.join(targetPath, DATA_FOLDER));
      continue;
    }
    fs.cpSync(source, path.join(targetPath, entry.name), { recursive: true, force: true });
  }
  const databasePath = path.join(targetPath, DATA_FOLDER, 'data', 'mariadb');
  rewriteMariaDbConfig(path.join(databasePath, 'my.ini'), databasePath);

  // The state file is copied last, so an interrupted copy is retried next time.
  const legacyState = path.join(legacyPath, LEGACY_STATE_FILE);
  if (fs.existsSync(legacyState)) fs.copyFileSync(legacyState, path.join(targetPath, STATE_FILE));
  const record = { from: legacyPath, migratedAt: now().toISOString() };
  fs.writeFileSync(path.join(targetPath, MARKER_FILE), `${JSON.stringify(record, null, 2)}\n`);
  try {
    fs.writeFileSync(path.join(legacyPath, NOTE_FILE), `PressDock is now Brain Press.\r\nThis data was copied to ${targetPath} on ${record.migratedAt}.\r\nOnce Brain Press shows your accounts and sites, you can delete this folder.\r\n`);
  } catch {
    // The note is a courtesy; the migration has already succeeded.
  }
  return { status: 'migrated', from: legacyPath };
}

module.exports = {
  DATA_FOLDER,
  MARKER_FILE,
  STATE_FILE,
  findLegacyProcesses,
  legacyUserDataCandidates,
  migrateLegacyUserData,
  rewriteMariaDbConfig
};
