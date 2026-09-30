// Helpers for building POSIX shell scripts that run inside a cPanel account.
// Every dynamic value is single-quoted; nothing user-controlled is ever
// interpolated into a script unquoted.

function shellQuote(value) {
  const text = String(value);
  if (text.includes('\0')) throw new Error('Shell values cannot contain NUL bytes.');
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

// Remote site paths are always relative to the account's home directory, e.g.
// "public_html/project37". Absolute paths and traversal are rejected.
function normalizeRemotePath(rawPath) {
  const text = String(rawPath ?? '').trim().replace(/\\/g, '/');
  if (!text) throw new Error('A remote folder is required.');
  if (/[\0\n\r\t]/.test(text)) throw new Error('Remote folder names cannot contain control characters.');
  if (text.startsWith('/') || text.startsWith('~')) throw new Error('Remote folders must be relative to the cPanel home directory, such as public_html/project1.');
  const segments = text.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (!segments.length || segments.some((segment) => segment === '..')) {
    throw new Error('Remote folders cannot contain ".." segments.');
  }
  return segments.join('/');
}

// A stable folder name for per-project backups on the server.
function remoteProjectKey(remotePath) {
  return normalizeRemotePath(remotePath).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
}

module.exports = { normalizeRemotePath, remoteProjectKey, shellQuote };
