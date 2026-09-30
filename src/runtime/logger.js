const fs = require('node:fs');
const path = require('node:path');

function createLogger(filePath, component) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  function write(level, message, details = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      component,
      message: String(message),
      details
    };
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  return Object.freeze({
    info: (message, details) => write('info', message, details),
    warn: (message, details) => write('warn', message, details),
    error: (message, details) => write('error', message, details),
    filePath
  });
}

module.exports = { createLogger };