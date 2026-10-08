const { Transform } = require('node:stream');

// Makes a dump from Brain Press's local MariaDB 11.8 importable by the MySQL 5.7/8
// or older MariaDB servers found on cPanel hosts:
//  - starts with the session settings mysqldump writes, so WordPress's
//    '0000-00-00 00:00:00' column defaults are accepted by MySQL 8's strict
//    default sql_mode (otherwise: ERROR 1067 Invalid default value);
//  - drops MariaDB's "/*M!999999\- enable the sandbox mode */" first line,
//    which the MySQL client rejects;
//  - maps MariaDB-only uca1400 collations to utf8mb4_unicode_520_ci;
//  - renames tables to the server's spelling. MariaDB on Windows stores table
//    names in lower case, so a "wpAB_" prefix comes back as "wpab_", which a
//    Linux server treats as different tables.
// Only statement heads and CREATE TABLE blocks are rewritten; row data passes
// through byte-for-byte.
const HEADER = [
  'SET NAMES utf8mb4;',
  "SET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';",
  'SET FOREIGN_KEY_CHECKS=0;',
  'SET UNIQUE_CHECKS=0;',
  ''
].join('\n');
const SANDBOX_LINE = /^\/\*M!999999\\- enable the sandbox mode \*\/\s*$/;
const COLLATION = /\b(utf8mb[34])_uca1400_[a-z0-9_]+\b/g;
const STATEMENT_HEAD = /^(DROP TABLE IF EXISTS|CREATE TABLE(?: IF NOT EXISTS)?|INSERT(?: IGNORE)? INTO|REPLACE INTO|LOCK TABLES|ALTER TABLE) `([^`]+)`/;
const HEAD_BYTES = 512;

function rewriteSchemaLine(line) {
  return line.replace(COLLATION, (_match, charset) => `${charset}_unicode_520_ci`);
}

// Maps a local table name to the server's: an existing server table with the
// same name in any case wins, then the wp-config prefix spelled as on the server.
function serverTableNamer(prefix, serverTables = []) {
  const existing = new Map(serverTables.filter((name) => name.startsWith(prefix)).map((name) => [name.toLowerCase(), name]));
  const lowerPrefix = prefix.toLowerCase();
  return (name) => existing.get(name.toLowerCase())
    || (name.toLowerCase().startsWith(lowerPrefix) ? `${prefix}${name.slice(prefix.length)}` : name);
}

class MysqlCompatTransform extends Transform {
  constructor({ tableName = (name) => name } = {}) {
    super();
    this.tableName = tableName;
    this.pending = [];
    this.pendingLength = 0;
    this.started = false;
    this.inCreate = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.push(Buffer.from(HEADER, 'utf8'));
  }

  _transform(chunk, _encoding, callback) {
    this.start();
    let start = 0;
    let newline = chunk.indexOf(0x0a, start);
    while (newline !== -1) {
      const piece = chunk.subarray(start, newline + 1);
      if (this.pendingLength) {
        this.pending.push(piece);
        this.emitLine(Buffer.concat(this.pending));
        this.pending = [];
        this.pendingLength = 0;
      } else {
        this.emitLine(piece);
      }
      start = newline + 1;
      newline = chunk.indexOf(0x0a, start);
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      this.pending.push(rest);
      this.pendingLength += rest.length;
    }
    callback();
  }

  _flush(callback) {
    this.start();
    if (this.pendingLength) this.emitLine(Buffer.concat(this.pending));
    callback();
  }

  // Renames the table in a statement head. Decoding as latin1 keeps every byte
  // of the rest of the line intact; non-ASCII table names are left alone.
  renameHead(line) {
    const head = line.subarray(0, HEAD_BYTES).toString('latin1');
    const match = head.match(STATEMENT_HEAD);
    if (!match) return { line, statement: null };
    const [whole, statement, name] = match;
    const renamed = /^[\x20-\x7e]+$/.test(name) ? this.tableName(name) : name;
    if (renamed === name) return { line, statement };
    return {
      line: Buffer.concat([Buffer.from(`${statement} \`${renamed}\``, 'latin1'), line.subarray(whole.length)]),
      statement
    };
  }

  emitLine(original) {
    const { line, statement } = this.renameHead(original);
    if (statement && statement.startsWith('CREATE TABLE')) this.inCreate = true;
    if (!this.inCreate) {
      if (line[0] === 0x2f && SANDBOX_LINE.test(line.toString('latin1').replace(/\r?\n$/, ''))) return;
      this.push(line);
      return;
    }
    const text = line.toString('utf8');
    if (/^\)/.test(text) || /;\s*$/.test(text)) this.inCreate = false;
    this.push(Buffer.from(rewriteSchemaLine(text), 'utf8'));
  }
}

module.exports = { MysqlCompatTransform, rewriteSchemaLine, serverTableNamer };
