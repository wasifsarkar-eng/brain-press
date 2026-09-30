// Builds one regular expression for WP-CLI `search-replace --regex` that
// rewrites a site URL in every form WordPress stores it:
//   https://example.com/project1   http://…   //example.com/project1
//   https:\/\/example.com\/project1 (JSON in block markup and options)
// The trailing guard stops "/project1" from also matching "/project10".

const DELIMITER = '~';

function parseSiteUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`"${rawUrl}" is not a valid site URL.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`"${rawUrl}" must start with http:// or https://.`);
  const path = url.pathname.replace(/\/+$/, '');
  return {
    scheme: url.protocol.slice(0, -1),
    host: url.host.toLowerCase(),
    segments: path.split('/').filter(Boolean),
    normalized: `${url.protocol}//${url.host.toLowerCase()}${path}`
  };
}

function escapeRegex(text) {
  return text.replace(/[\\^$.*+?()[\]{}|~\/#-]/g, '\\$&');
}

function escapeReplacement(text) {
  return text.replace(/\\/g, '\\\\').replace(/\$/g, '\\$');
}

function buildUrlRewrite({ from, to, matchWww = false }) {
  const source = parseSiteUrl(from);
  const target = parseSiteUrl(to);
  const hostWithoutWww = source.host.replace(/^www\./, '');
  const hostPattern = matchWww ? `(?:www\\.)?${escapeRegex(hostWithoutWww)}` : escapeRegex(source.host);
  const pathPattern = source.segments.map((segment) => `\\\\?/${escapeRegex(segment)}`).join('');
  const pattern = `(?:https?:)?(\\\\?/\\\\?/)${hostPattern}${pathPattern}(?![A-Za-z0-9_.-]|:[0-9])`;
  const targetRest = `${target.host}${target.segments.map((segment) => `/${segment}`).join('')}`;
  const replacement = `${target.scheme}:\${1}${escapeReplacement(targetRest)}`;
  return { pattern, replacement, delimiter: DELIMITER, from: source.normalized, to: target.normalized };
}

// Mirrors what WP-CLI will do, for tests and previews.
function applyUrlRewrite(text, rewrite) {
  const expression = new RegExp(rewrite.pattern, 'g');
  return String(text).replace(expression, (_match, slashes) => rewrite.replacement
    .replace(/\\\\/g, '\u0000')
    .replace(/\\\$/g, '$')
    .replace('${1}', slashes)
    .replace(/\u0000/g, '\\'));
}

module.exports = { applyUrlRewrite, buildUrlRewrite, parseSiteUrl };
