const { shellQuote: q } = require('./shell');

// Every script runs through `sh -s` from the account's home directory and
// keeps its scratch files and backups in ~/.brainpress (created mode 700).

const PULL_EXCLUDES = [
  'error_log',
  './.git',
  './wp-content/cache',
  './wp-content/upgrade',
  './wp-content/debug.log',
  './wp-content/updraft',
  './wp-content/ai1wm-backups',
  './wp-content/backups-dup-lite',
  './wp-content/backups-dup-pro',
  './wp-content/backup-db',
  './wp-content/wpvividbackups',
  './wp-content/uploads/backwpup-*'
];

function fail(message, code) {
  return `{ echo ${q(`BRAINPRESS_ERROR: ${message}`)} >&2; exit ${code}; }`;
}

function prelude() {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    'umask 077',
    `mkdir -p .brainpress/tmp .brainpress/backups || ${fail('Could not create the .brainpress folder in the home directory. The disk quota may be full.', 90)}`,
    'if command -v nice >/dev/null 2>&1; then PD_NICE="nice -n 10"; else PD_NICE=""; fi',
    `PD_STATUS=$(mktemp .brainpress/tmp/status.XXXXXX) || ${fail('Could not create a temporary file in ~/.brainpress.', 90)}`,
    'trap \'rm -f "$PD_STATUS"\' EXIT'
  ].join('\n');
}

// Database access uses the credentials from the site's own wp-config.php. The
// password travels in MYSQL_PWD inside the script (never in argv), and the
// cPanel-managed ~/.my.cnf is skipped because its [client] password would
// override the WordPress database user's password.
function databaseFunctions(db) {
  const connection = db.connection || {};
  const connectionArgs = [
    `--user=${q(db.user)}`,
    `--host=${q(connection.host || 'localhost')}`,
    connection.port ? `--port=${q(connection.port)}` : '',
    connection.socket ? `--socket=${q(connection.socket)}` : ''
  ].filter(Boolean).join(' ');
  return [
    `MYSQL_PWD=${q(db.password)}; export MYSQL_PWD`,
    `PD_DB=${q(db.database)}`,
    `PD_CLIENT=$(command -v mysql 2>/dev/null || command -v mariadb 2>/dev/null) || ${fail('The mysql client is not available on this server.', 64)}`,
    `PD_DUMP=$(command -v mysqldump 2>/dev/null || command -v mariadb-dump 2>/dev/null) || ${fail('mysqldump is not available on this server.', 64)}`,
    'if [ -r /etc/my.cnf ]; then PD_DEFAULTS=--defaults-file=/etc/my.cnf; elif [ -r /etc/mysql/my.cnf ]; then PD_DEFAULTS=--defaults-file=/etc/mysql/my.cnf; else PD_DEFAULTS=--no-defaults; fi',
    'if "$PD_DUMP" --help 2>/dev/null | grep -q -- "--set-gtid-purged"; then PD_GTID=--set-gtid-purged=OFF; else PD_GTID=; fi',
    `pd_sql() { "$PD_CLIENT" "$PD_DEFAULTS" ${connectionArgs} --default-character-set=utf8mb4 "$@"; }`,
    `pd_dump() { $PD_NICE "$PD_DUMP" "$PD_DEFAULTS" ${connectionArgs} --default-character-set=utf8mb4 $PD_GTID "$@"; }`,
    'pd_q() { pd_sql --batch --skip-column-names -e "$1" "$PD_DB"; }',
    // The client's "ERROR 1067 (42000) at line 12: ..." line, without the
    // statement it echoes or its warnings.
    `pd_reason() { pd_r=$(printf '%s\\n' "$1" | grep -E '^ERROR' | head -n 1); [ -n "$pd_r" ] || pd_r=$(printf '%s\\n' "$1" | grep -v '^WARNING' | tail -n 2 | tr '\\n' ' '); printf '%s' "$pd_r" | cut -c1-400; }`,
    `if ! pd_err=$(pd_q 'SELECT 1' 2>&1 >/dev/null); then printf 'BRAINPRESS_ERROR: The site database rejected the login in wp-config.php (%s)\\n' "$(printf '%s' "$pd_err" | tr '\\n' ' ')" >&2; exit 66; fi`
  ].join('\n');
}

function likePrefix(prefix) {
  return `${prefix.replace(/_/g, '\\_')}%`;
}

// Writes a gzipped dump of only this site's tables (by table prefix), so other
// applications sharing the database are never read or overwritten.
function dumpPrefixTables(prefix, destination) {
  const output = destination ? `gzip -c > ${destination}` : 'gzip -c';
  return [
    `PD_TABLES=$(pd_q ${q(`SHOW TABLES LIKE '${likePrefix(prefix)}'`)}) || ${fail('Could not list the site tables.', 65)}`,
    `[ -n "$PD_TABLES" ] || ${fail(`The database has no tables starting with ${prefix}.`, 65)}`,
    'set -f',
    "IFS='\n'",
    'set -- $PD_TABLES',
    "IFS=' \t\n'",
    'set +f',
    `{ pd_dump --single-transaction --quick --skip-lock-tables --no-tablespaces --hex-blob --skip-comments "$PD_DB" "$@"; echo $? > "$PD_STATUS"; } | ${output}`,
    `[ "$(cat "$PD_STATUS")" = 0 ] || ${fail('mysqldump could not export the site tables.', 66)}`
  ].join('\n');
}

function discoverScript(webRoots) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    'pd_emit() {',
    '  if [ -f "$1/wp-includes/version.php" ]; then',
    `    v=$(sed -n "s/^\\$wp_version[[:space:]]*=[[:space:]]*'\\([^']*\\)'.*/\\1/p" "$1/wp-includes/version.php" | head -n 1)`,
    '    if [ -f "$1/wp-config.php" ]; then c=site; elif [ -f "$1/../wp-config.php" ] && [ ! -f "$1/../wp-settings.php" ]; then c=parent; else c=none; fi',
    "    printf 'WP\\t%s\\t%s\\t%s\\n' \"$1\" \"$v\" \"$c\"",
    '  else',
    "    printf 'DIR\\t%s\\t\\t\\n' \"$1\"",
    '  fi',
    '}',
    `for pd_root in ${webRoots.map(q).join(' ')}; do`,
    "  if [ ! -d \"$pd_root\" ]; then printf 'MISSING\\t%s\\t\\t\\n' \"$pd_root\"; continue; fi",
    '  pd_emit "$pd_root"',
    '  for pd_dir in "$pd_root"/*/; do',
    '    [ -d "$pd_dir" ] || continue',
    '    [ -L "${pd_dir%/}" ] && continue',
    '    pd_emit "${pd_dir%/}"',
    '  done',
    'done'
  ].join('\n');
}

function readConfigScript(sitePath, location) {
  const file = location === 'parent' ? `${sitePath}/../wp-config.php` : `${sitePath}/wp-config.php`;
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `[ -r ${q(file)} ] || ${fail(`${file} is missing or not readable.`, 67)}`,
    `cat -- ${q(file)}`
  ].join('\n');
}

function sizeScript(sitePath) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `printf 'TOTAL\\t%s\\n' "$(du -sk ${q(sitePath)} 2>/dev/null | cut -f1)"`,
    `printf 'UPLOADS\\t%s\\n' "$(du -sk ${q(`${sitePath}/wp-content/uploads`)} 2>/dev/null | cut -f1)"`
  ].join('\n');
}

// cPanel picks a site's PHP with a handler line that MultiPHP writes into
// .htaccess (ea-php81, or alt-php81 on CloudLinux), in the site folder or a
// parent. The command-line PHP is reported too; it can differ from the web one.
function phpVersionScript(sitePath) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `pd_dir=${q(sitePath)}`,
    'pd_handler=',
    'while [ -n "$pd_dir" ]; do',
    '  if [ -f "$pd_dir/.htaccess" ]; then',
    "    pd_handler=$(grep -v '^[[:space:]]*#' \"$pd_dir/.htaccess\" 2>/dev/null | grep -o -E '(ea|alt)-php[0-9]{2,3}' | head -n 1)",
    '    [ -n "$pd_handler" ] && break',
    '  fi',
    '  case "$pd_dir" in */*) pd_dir=${pd_dir%/*} ;; *) pd_dir= ;; esac',
    'done',
    "printf 'HANDLER\\t%s\\n' \"$pd_handler\"",
    "printf 'CLI\\t%s\\n' \"$(php -r 'echo PHP_VERSION;' 2>/dev/null)\""
  ].join('\n');
}

// "ea-php81" -> "8.1", "ea-php74" -> "7.4", "alt-php83" -> "8.3".
function phpMinorFromHandler(handler) {
  const digits = String(handler || '').match(/php(\d)(\d+)$/);
  return digits ? `${digits[1]}.${digits[2]}` : null;
}

function statsSql(prefix) {
  const table = (name) => `\`${prefix}${name}\``;
  const like = likePrefix(prefix);
  return [
    `SELECT 'SITEURL', option_value FROM ${table('options')} WHERE option_name = 'siteurl';`,
    `SELECT 'HOME', option_value FROM ${table('options')} WHERE option_name = 'home';`,
    `SELECT 'POSTS', COUNT(*), COALESCE(MAX(post_modified_gmt), '') FROM ${table('posts')};`,
    `SELECT 'COMMENTS', COUNT(*), COALESCE(MAX(comment_date_gmt), '') FROM ${table('comments')};`,
    `SELECT 'USERS', COUNT(*) FROM ${table('users')};`,
    `SELECT 'TABLES', COALESCE(SUM(TABLE_NAME LIKE '${like}'), 0), COALESCE(SUM(TABLE_NAME NOT LIKE '${like}'), 0), COALESCE(SUM(IF(TABLE_NAME LIKE '${like}', DATA_LENGTH + INDEX_LENGTH, 0)), 0) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE();`
  ].join(' ');
}

function databaseInfoScript(db, prefix) {
  return [
    prelude(),
    databaseFunctions(db),
    "printf 'VERSION\\t%s\\n' \"$(pd_q 'SELECT VERSION()')\"",
    `pd_q ${q(statsSql(prefix))} || ${fail('Could not read the WordPress tables. Check the table prefix in wp-config.php.', 66)}`,
    // Exact table names, so a push can match the server's spelling of the prefix.
    `pd_q ${q(`SHOW TABLES LIKE '${likePrefix(prefix)}'`)} | awk '{ print "TABLE_NAME\\t" $0 }'`
  ].join('\n');
}

function dumpScript(db, prefix) {
  return [prelude(), databaseFunctions(db), dumpPrefixTables(prefix)].join('\n');
}

function archiveScript(sitePath, { excludes = [] } = {}) {
  const excludeArgs = [...PULL_EXCLUDES, ...excludes].map((pattern) => `--exclude=${q(pattern)}`).join(' ');
  return [
    prelude(),
    `cd ${q(sitePath)} || ${fail(`${sitePath} does not exist.`, 70)}`,
    `$PD_NICE tar -czf - ${excludeArgs} .`,
    'pd_tar=$?',
    // GNU tar exits 1 when a file changes while it is read, which is routine on a live site.
    `[ "$pd_tar" -le 1 ] || ${fail('tar could not archive the site files.', 71)}`
  ].join('\n');
}

function verifyUploadScript(remoteFile) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `[ -f ${q(remoteFile)} ] || ${fail('The uploaded file is missing on the server.', 72)}`,
    `printf 'SIZE\\t%s\\n' "$(wc -c < ${q(remoteFile)} | tr -d ' ')"`,
    `if command -v sha256sum >/dev/null 2>&1; then printf 'SHA256\\t%s\\n' "$(sha256sum ${q(remoteFile)} | cut -d' ' -f1)"; fi`
  ].join('\n');
}

// Backs up exactly what an update will overwrite, then applies the uploaded
// files and database. `paths` are the top-level entries inside the upload
// archive; `database` is null when the database is not part of this update.
function applyScript({ sitePath, backupDir, paths, filesArchive, databaseFile, db, prefix, keepBackups = 5, projectBackupRoot }) {
  const lines = [prelude()];
  if (databaseFile) lines.push(databaseFunctions(db));
  lines.push(
    `PD_SITE=${q(sitePath)}`,
    `PD_BK=${q(backupDir)}`,
    `[ -d "$PD_SITE" ] || ${fail(`${sitePath} does not exist on the server.`, 70)}`,
    `mkdir -p "$PD_BK" || ${fail('Could not create the backup folder.', 73)}`
  );
  if (databaseFile) {
    lines.push(
      `gzip -t ${q(databaseFile)} || ${fail('The uploaded database file is damaged.', 74)}`,
      dumpPrefixTables(prefix, '"$PD_BK/db.sql.gz"')
    );
  }
  if (filesArchive) {
    lines.push(
      `gzip -t ${q(filesArchive)} || ${fail('The uploaded files archive is damaged.', 74)}`,
      ': > "$PD_BK/manifest.txt"',
      'set --',
      `for pd_path in ${paths.map(q).join(' ')}; do`,
      '  printf \'%s\\n\' "$pd_path" >> "$PD_BK/manifest.txt"',
      '  [ -e "$PD_SITE/$pd_path" ] && set -- "$@" "$pd_path"',
      'done',
      'if [ "$#" -gt 0 ]; then',
      '  (cd "$PD_SITE" && $PD_NICE tar -czf "$HOME/$PD_BK/files.tar.gz" "$@")',
      '  pd_tar=$?',
      `  [ "$pd_tar" -le 1 ] || ${fail('Could not back up the current files, so nothing was changed.', 75)}`,
      'fi'
    );
  }
  lines.push("printf 'BACKUP\\t%s\\n' \"$PD_BK\"");
  if (filesArchive) {
    lines.push(
      // Web servers must be able to read pushed files, so extract with 022, not 077.
      `(umask 022 && cd "$PD_SITE" && tar -xzf "$HOME/"${q(filesArchive)}) || ${fail('Extracting the files failed part-way. Restore the backup from Brain Press.', 76)}`,
      "printf 'FILES\\tapplied\\n'"
    );
  }
  if (databaseFile) {
    lines.push(
      // The client's own error (such as "ERROR 1067 ... at line 12") goes into the message.
      `if ! pd_err=$(gzip -dc ${q(databaseFile)} | pd_sql "$PD_DB" 2>&1 >/dev/null); then printf 'BRAINPRESS_ERROR: Importing the database failed part-way (%s). Restore the backup from Brain Press.\\n' "$(pd_reason "$pd_err")" >&2; exit 77; fi`,
      `printf 'SITEURL\\t%s\\n' "$(pd_q ${q(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'siteurl'`)})"`,
      "printf 'DATABASE\\tapplied\\n'"
    );
  }
  if (projectBackupRoot) {
    lines.push(
      `pd_count=$(ls -1 ${q(projectBackupRoot)} 2>/dev/null | wc -l | tr -d ' ')`,
      `if [ "$pd_count" -gt ${Number(keepBackups)} ]; then`,
      `  ls -1 ${q(projectBackupRoot)} | sort | head -n $((pd_count - ${Number(keepBackups)})) | while IFS= read -r pd_old; do rm -rf ${q(projectBackupRoot)}/"$pd_old"; done`,
      'fi'
    );
  }
  return lines.join('\n');
}

// Sets PD_STATE for a publish target: missing, empty, nonempty, notdir,
// noparent, or symlink. Every existing part of the path must be a real folder,
// so a symbolic link can never lead a publish outside the account.
function folderStateLines(sitePath) {
  return [
    `pd_rest=${q(sitePath)}`,
    'pd_cur=',
    'PD_STATE=',
    'while [ -n "$pd_rest" ] && [ -z "$PD_STATE" ]; do',
    '  case "$pd_rest" in */*) pd_seg=${pd_rest%%/*}; pd_rest=${pd_rest#*/} ;; *) pd_seg=$pd_rest; pd_rest= ;; esac',
    '  pd_cur=${pd_cur:+$pd_cur/}$pd_seg',
    '  if [ -L "$pd_cur" ]; then PD_STATE=symlink',
    '  elif [ -e "$pd_cur" ] && [ ! -d "$pd_cur" ]; then PD_STATE=notdir',
    '  elif [ ! -e "$pd_cur" ] && [ -n "$pd_rest" ]; then PD_STATE=noparent',
    '  fi',
    'done',
    'if [ -z "$PD_STATE" ]; then',
    '  if [ ! -e "$pd_cur" ]; then PD_STATE=missing',
    '  elif [ -z "$(ls -A "$pd_cur" 2>/dev/null)" ]; then PD_STATE=empty',
    '  else PD_STATE=nonempty; fi',
    'fi'
  ].join('\n');
}

// Read-only facts for publishing a local site: the home folder, the target
// folder's state, and (when cPanel's uapi is available) domains and the
// database name prefix.
function publishTargetsScript(sitePath) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    "printf 'HOME\\t%s\\n' \"$HOME\"",
    sitePath ? folderStateLines(sitePath) : 'PD_STATE=',
    "printf 'STATE\\t%s\\n' \"$PD_STATE\"",
    'if command -v uapi >/dev/null 2>&1; then',
    "  printf 'DOMAINS\\t%s\\n' \"$(uapi --output=json DomainInfo domains_data 2>/dev/null | tr -d '\\n')\"",
    "  printf 'MYSQL\\t%s\\n' \"$(uapi --output=json Mysql get_restrictions 2>/dev/null | tr -d '\\n')\"",
    'fi'
  ].join('\n');
}

// cPanel's command-line API, run as the account itself. Values are
// URI-encoded, as uapi expects on the command line.
function uapiScript(module, fn, args = {}) {
  const pairs = Object.entries(args).map(([key, value]) => q(`${key}=${encodeURIComponent(value)}`)).join(' ');
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `command -v uapi >/dev/null 2>&1 || ${fail("cPanel's uapi command is not available over SSH on this server. Create the database in cPanel and choose \"Use an existing database\".", 80)}`,
    `uapi --output=json ${module} ${fn} ${pairs}`
  ].join('\n');
}

// Puts a local site into a folder that is missing or empty, with its own
// database tables. Nothing that was there before is overwritten: the folder
// and the table prefix are checked again here, and if a step fails, only what
// this script created is removed.
function publishScript({ sitePath, filesArchive, configFile, htaccessFile, databaseFile, db, prefix }) {
  const like = likePrefix(prefix);
  return [
    prelude(),
    databaseFunctions(db),
    `PD_SITE=${q(sitePath)}`,
    folderStateLines(sitePath),
    `case "$PD_STATE" in missing|empty) ;; *) ${fail(`${sitePath} is no longer a new or empty folder, so nothing was published.`, 81)} ;; esac`,
    `gzip -t ${q(filesArchive)} || ${fail('The uploaded files archive is damaged.', 74)}`,
    `gzip -t ${q(databaseFile)} || ${fail('The uploaded database file is damaged.', 74)}`,
    // Case-insensitive, so "wpAB_" tables also block a "wpab_" publish.
    `pd_taken=$(pd_q ${q(`SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) LIKE LOWER('${like}')`)}) || ${fail('Could not list the tables in the database.', 65)}`,
    `[ "$pd_taken" = 0 ] || ${fail(`The database already has tables starting with ${prefix}, so nothing was published.`, 82)}`,
    'PD_CREATED=0',
    'pd_undo() {',
    '  if [ "$PD_CREATED" = 1 ]; then rm -rf -- "$PD_SITE"; else find "$PD_SITE" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; fi',
    `  pd_q ${q(`SHOW TABLES LIKE '${like}'`)} 2>/dev/null | while IFS= read -r pd_t; do printf 'DROP TABLE \`%s\`;\\n' "$pd_t" | pd_sql "$PD_DB" 2>/dev/null; done`,
    '}',
    `if [ "$PD_STATE" = missing ]; then (umask 022 && mkdir -- "$PD_SITE") || ${fail(`Could not create ${sitePath}.`, 83)}; PD_CREATED=1; fi`,
    `(umask 022 && cd "$PD_SITE" && tar -xzf "$HOME/"${q(filesArchive)}) || { pd_undo; ${fail('Extracting the files failed, so the publish was undone.', 84)}; }`,
    `cp -- ${q(configFile)} "$PD_SITE/wp-config.php" && chmod 644 "$PD_SITE/wp-config.php" || { pd_undo; ${fail('Could not write wp-config.php, so the publish was undone.', 84)}; }`,
    `cp -- ${q(htaccessFile)} "$PD_SITE/.htaccess" && chmod 644 "$PD_SITE/.htaccess" || { pd_undo; ${fail('Could not write .htaccess, so the publish was undone.', 84)}; }`,
    `if ! pd_err=$(gzip -dc ${q(databaseFile)} | pd_sql "$PD_DB" 2>&1 >/dev/null); then pd_undo; printf 'BRAINPRESS_ERROR: Importing the database failed (%s), so the publish was undone.\\n' "$(pd_reason "$pd_err")" >&2; exit 85; fi`,
    `printf 'SITEURL\\t%s\\n' "$(pd_q ${q(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'siteurl'`)})"`,
    "printf 'PUBLISHED\\t%s\\n' \"$PD_SITE\""
  ].join('\n');
}

function readManifestScript(backupDir) {
  return [
    'set -u',
    `cd "$HOME" || ${fail('The home directory is not accessible.', 90)}`,
    `[ -d ${q(backupDir)} ] || ${fail('That backup no longer exists on the server.', 78)}`,
    `[ -f ${q(`${backupDir}/db.sql.gz`)} ] && printf 'DB\\n'`,
    `[ -f ${q(`${backupDir}/files.tar.gz`)} ] && printf 'FILES\\n'`,
    `[ -f ${q(`${backupDir}/manifest.txt`)} ] && sed 's/^/PATH\\t/' ${q(`${backupDir}/manifest.txt`)}`,
    'exit 0'
  ].join('\n');
}

function removeFilesScript(files) {
  return ['cd "$HOME" || exit 0', `rm -f ${files.map(q).join(' ')}`].join('\n');
}

module.exports = {
  PULL_EXCLUDES,
  applyScript,
  archiveScript,
  databaseInfoScript,
  discoverScript,
  phpMinorFromHandler,
  phpVersionScript,
  publishScript,
  publishTargetsScript,
  uapiScript,
  dumpScript,
  readConfigScript,
  readManifestScript,
  removeFilesScript,
  sizeScript,
  verifyUploadScript
};
