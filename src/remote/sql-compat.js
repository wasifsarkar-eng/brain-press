const { Transform } = require('node:stream');

// Makes a dump from Brain Press's local MariaDB 11.8 importable by the MySQL 5.7/8
// or older MariaDB servers found on cPanel hosts:
//  - drops MariaDB's "/*M!999999\- enable the sandbox mode */" first line,
//    which the MySQL client rejects;
//  - maps MariaDB-only uca1400 collations to utf8mb4_unicode_520_ci.
// Only schema lines are rewritten; INSERT lines (site content) pass through
// byte-for-byte.
const SANDBOX_LINE = /^\/\*M!999999\\- enable the sandbox mode \*\/\s*$/;
const COLLATION = /\b(utf8mb[34])_uca1400_[a-z0-9_]+\b/g;
const INSERT = Buffer.from('INSERT');

function rewriteSchemaLine(line) {
  return line.replace(COLLATION, (_match, charset) => `${charset}_unicode_520_ci`);
}

class MysqlCompatTransform extends Transform {
  constructor() {
    super();
    this.pending = [];
    this.pendingLength = 0;
  }

  _transform(chunk, _encoding, callback) {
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
    if (this.pendingLength) this.emitLine(Buffer.concat(this.pending));
    callback();
  }

  emitLine(line) {
    if (line.subarray(0, INSERT.length).equals(INSERT)) {
      this.push(line);
      return;
    }
    const text = line.toString('utf8');
    if (SANDBOX_LINE.test(text.replace(/\r?\n$/, ''))) return;
    this.push(Buffer.from(rewriteSchemaLine(text), 'utf8'));
  }
}

module.exports = { MysqlCompatTransform, rewriteSchemaLine };
