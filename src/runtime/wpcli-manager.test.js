const assert = require('node:assert/strict');
const test = require('node:test');
const { WPCLIManager } = require('./wpcli-manager');

test('WP-CLI detection runs only for the selected project', async () => {
  const commands = [];
  const manager = new WPCLIManager({ executor: {
    runCommand: async (command, options) => {
      commands.push({ command, options });
      return { exitCode: 0, stdout: 'WP-CLI 2.11.0' };
    }
  } });

  const result = await manager.detect('/home/account/public_html/project37');

  assert.equal(result.available, true);
  assert.equal(commands.length, 1);
  assert.match(commands[0].command, /project37/);
});

test('WP-CLI detection reports a clear missing-tool result', async () => {
  const manager = new WPCLIManager({ executor: {
    runCommand: async () => ({ exitCode: 127, stderr: 'wp: command not found' })
  } });

  const result = await manager.detect('/home/account/public_html/project37');

  assert.equal(result.available, false);
  assert.match(result.error, /command not found/);
});