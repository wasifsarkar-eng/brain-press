// Reads and adapts wp-config.php without executing PHP. Only literal string
// values are accepted; computed values (getenv(), concatenation) are refused
// with a clear message rather than guessed.

const DEFINE_PATTERN = (name) => new RegExp(
  String.raw`define\s*\(\s*(['"])${name}\1\s*,\s*((?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[^;]*?))\s*(?:,\s*(?:true|false)\s*)?\)\s*;`,
  'i'
);

function phpLiteral(expression) {
  const text = String(expression ?? '').trim();
  if (/^'(?:[^'\\]|\\.)*'$/s.test(text)) {
    return text.slice(1, -1).replace(/\\(['\\])/g, '$1');
  }
  if (/^"(?:[^"\\]|\\.)*"$/s.test(text)) {
    const inner = text.slice(1, -1);
    if (/(^|[^\\])\$/.test(inner)) return undefined;
    return inner.replace(/\\(["\\$])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if (/^-?\d+$/.test(text)) return Number(text);
  return undefined;
}

function readDefine(content, name) {
  const match = content.match(DEFINE_PATTERN(name));
  if (!match) return { found: false };
  return { found: true, value: phpLiteral(match[2]), raw: match[0] };
}

function parseDbHost(value) {
  const text = String(value || 'localhost').trim();
  const ipv6 = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (ipv6) return { host: ipv6[1], port: ipv6[2] ? Number(ipv6[2]) : null, socket: null };
  const index = text.indexOf(':');
  if (index === -1) return { host: text, port: null, socket: null };
  const host = text.slice(0, index) || 'localhost';
  const rest = text.slice(index + 1);
  if (/^\d+$/.test(rest)) return { host, port: Number(rest), socket: null };
  if (rest.startsWith('/')) return { host, port: null, socket: rest };
  const [portText, socket] = rest.split(':');
  return { host, port: /^\d+$/.test(portText) ? Number(portText) : null, socket: socket || null };
}

function parseWpConfig(content) {
  const text = String(content || '');
  if (!/<\?php/.test(text)) throw new Error('wp-config.php does not look like a PHP file.');
  const required = {};
  for (const name of ['DB_NAME', 'DB_USER', 'DB_PASSWORD']) {
    const entry = readDefine(text, name);
    if (!entry.found) throw new Error(`wp-config.php does not define ${name}.`);
    if (typeof entry.value !== 'string') {
      throw new Error(`wp-config.php computes ${name} instead of setting it directly, so Brain Press cannot read it safely.`);
    }
    required[name] = entry.value;
  }
  const hostEntry = readDefine(text, 'DB_HOST');
  if (hostEntry.found && typeof hostEntry.value !== 'string') {
    throw new Error('wp-config.php computes DB_HOST instead of setting it directly, so Brain Press cannot read it safely.');
  }
  const prefixMatch = text.match(/\$table_prefix\s*=\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*;/);
  const tablePrefix = prefixMatch ? phpLiteral(prefixMatch[1]) : null;
  if (typeof tablePrefix !== 'string' || !/^[A-Za-z0-9_]+$/.test(tablePrefix)) {
    throw new Error('wp-config.php does not set a valid $table_prefix.');
  }
  for (const name of ['DB_NAME', 'DB_USER']) {
    if (/[\n\r\0]/.test(required[name])) throw new Error(`${name} in wp-config.php contains unsupported characters.`);
  }
  const multisite = readDefine(text, 'MULTISITE');
  const allowMultisite = readDefine(text, 'WP_ALLOW_MULTISITE');
  return {
    database: required.DB_NAME,
    user: required.DB_USER,
    password: required.DB_PASSWORD,
    dbHost: hostEntry.found ? hostEntry.value : 'localhost',
    connection: parseDbHost(hostEntry.found ? hostEntry.value : 'localhost'),
    tablePrefix,
    multisite: multisite.found && multisite.value === true,
    allowMultisite: allowMultisite.found && allowMultisite.value === true
  };
}

function phpString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function replaceOrCollect(content, name, value, missing) {
  const statement = `define( '${name}', ${typeof value === 'boolean' ? String(value) : phpString(value)} );`;
  const pattern = DEFINE_PATTERN(name);
  if (pattern.test(content)) return content.replace(pattern, () => statement);
  missing.push(statement);
  return content;
}

// Points a pulled wp-config.php at the local database and URL. Everything else
// the site defines (plugin keys, memory limits, custom constants) is kept.
function adaptWpConfigForLocal(content, { database, user, password, host, port, url }) {
  parseWpConfig(content);
  let text = String(content);
  const missing = [];
  text = replaceOrCollect(text, 'DB_NAME', database, missing);
  text = replaceOrCollect(text, 'DB_USER', user, missing);
  text = replaceOrCollect(text, 'DB_PASSWORD', password, missing);
  text = replaceOrCollect(text, 'DB_HOST', `${host}:${port}`, missing);
  text = replaceOrCollect(text, 'WP_HOME', url, missing);
  text = replaceOrCollect(text, 'WP_SITEURL', url, missing);
  text = replaceOrCollect(text, 'WP_ENVIRONMENT_TYPE', 'local', missing);
  // Live-only settings that break a plain-HTTP localhost copy.
  if (DEFINE_PATTERN('FORCE_SSL_ADMIN').test(text)) text = replaceOrCollect(text, 'FORCE_SSL_ADMIN', false, []);
  if (DEFINE_PATTERN('COOKIE_DOMAIN').test(text)) text = replaceOrCollect(text, 'COOKIE_DOMAIN', false, []);
  return insertDefinitions(text, missing, 'Brain Press local settings');
}

const SALT_NAMES = ['AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY', 'NONCE_KEY', 'AUTH_SALT', 'SECURE_AUTH_SALT', 'LOGGED_IN_SALT', 'NONCE_SALT'];

// The wp-config.php for the first publish of a site made on this computer:
// the cPanel database, the live URL, debugging off, and new keys and salts so
// local login cookies are not valid on the live site.
function adaptWpConfigForServer(content, { database, user, password, host = 'localhost', url, salts }) {
  parseWpConfig(content);
  if (!Array.isArray(salts) || salts.length !== SALT_NAMES.length) throw new Error('Eight new keys and salts are needed.');
  let text = String(content);
  const missing = [];
  text = replaceOrCollect(text, 'DB_NAME', database, missing);
  text = replaceOrCollect(text, 'DB_USER', user, missing);
  text = replaceOrCollect(text, 'DB_PASSWORD', password, missing);
  text = replaceOrCollect(text, 'DB_HOST', host, missing);
  text = replaceOrCollect(text, 'WP_HOME', url, missing);
  text = replaceOrCollect(text, 'WP_SITEURL', url, missing);
  text = replaceOrCollect(text, 'WP_ENVIRONMENT_TYPE', 'production', missing);
  for (const name of ['WP_DEBUG', 'WP_DEBUG_LOG', 'WP_DEBUG_DISPLAY']) {
    if (DEFINE_PATTERN(name).test(text)) text = replaceOrCollect(text, name, false, []);
  }
  SALT_NAMES.forEach((name, index) => { text = replaceOrCollect(text, name, salts[index], missing); });
  return insertDefinitions(text, missing, 'Brain Press server settings');
}

function insertDefinitions(text, missing, label) {
  if (!missing.length) return text;
  const block = `/* ${label} */\n${missing.join('\n')}\n`;
  const markers = [/\/\*\s*That's all, stop editing!/i, /require_once\s*\(?\s*ABSPATH\s*\.\s*['"]wp-settings\.php['"]/];
  for (const marker of markers) {
    const match = text.match(marker);
    if (match) return `${text.slice(0, match.index)}${block}\n${text.slice(match.index)}`;
  }
  return text.replace(/<\?php[^\S\n]*\n?/, (opening) => `${opening.trimEnd()}\n${block}`);
}

// WordPress's standard rewrite rules for a site at a URL path such as
// "project1", so permalinks work in a sub-folder.
function wordpressHtaccess(urlPath) {
  const base = urlPath ? `/${urlPath}/` : '/';
  return [
    '# BEGIN WordPress',
    '<IfModule mod_rewrite.c>',
    'RewriteEngine On',
    `RewriteBase ${base}`,
    'RewriteRule ^index\\.php$ - [L]',
    'RewriteCond %{REQUEST_FILENAME} !-f',
    'RewriteCond %{REQUEST_FILENAME} !-d',
    `RewriteRule . ${base}index.php [L]`,
    '</IfModule>',
    '# END WordPress',
    ''
  ].join('\n');
}

module.exports = { adaptWpConfigForLocal, adaptWpConfigForServer, parseDbHost, parseWpConfig, phpLiteral, wordpressHtaccess };
