const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { allocatePort } = require('./ports');
const { PhpManager } = require('./php-manager');
const { createPhpIni } = require('./runtime-manager');

const runtimeRoot = path.resolve(__dirname, '../../build/runtime/php');
const runtimeAvailable = fs.existsSync(path.join(runtimeRoot, 'php.exe'));

test('bundled PHP validates WordPress extensions and serves a local site', { skip: !runtimeAvailable && 'Windows PHP bundle has not been staged.' }, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press PHP integration '));
  context.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const phpIniPath = path.join(tempRoot, 'php.ini');
  const extensionPath = path.join(runtimeRoot, 'ext');
  fs.writeFileSync(phpIniPath, createPhpIni({
    extensionPath,
    logPath: path.join(tempRoot, 'php-error.log'),
    tempPath: tempRoot
  }));
  const documentRoot = path.join(tempRoot, 'site with spaces');
  fs.mkdirSync(documentRoot);
  fs.writeFileSync(path.join(documentRoot, 'index.php'), '<?php header("Content-Type: text/plain"); echo "Brain Press PHP works";');

  const manager = new PhpManager({
    phpRoot: runtimeRoot,
    phpIniPath,
    logsPath: path.join(tempRoot, 'logs'),
    environment: {
      PATH: [runtimeRoot, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(path.delimiter),
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      TEMP: tempRoot,
      TMP: tempRoot
    }
  });
  const validation = await manager.validatePhpRuntime();
  assert.equal(validation.valid, true, validation.error || JSON.stringify(validation.extensions));
  const port = await allocatePort({ start: 18010, end: 18999 });
  await manager.startSite({ siteId: 'integration', documentRoot, port });
  try {
    const deadline = Date.now() + 10000;
    let responseText = '';
    while (Date.now() < deadline) {
      try {
        responseText = await new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${port}/`, (response) => {
            let body = '';
            response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
            response.once('end', () => resolve(body));
          }).once('error', reject);
        });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.equal(responseText, 'Brain Press PHP works');
  } finally {
    await manager.stopSite('integration');
  }
});