const assert = require('node:assert/strict');
const test = require('node:test');
const { DeploymentManager, buildUrlReplacements, normalizeProjectConfig, projectRoute, deriveProjectId } = require('./deployment-manager');

test('URL replacement builder handles local staging and production mappings', () => {
  const map = buildUrlReplacements({
    from: 'http://project37.local',
    to: 'https://project37-staging.example.com'
  });

  assert.ok(map.some((entry) => entry.from === 'http://project37.local' && entry.to === 'https://project37-staging.example.com'));
  assert.ok(map.some((entry) => entry.from === 'http://project37.local/' && entry.to === 'https://project37-staging.example.com/'));
  assert.ok(map.some((entry) => entry.from === 'project37.local' && entry.to === 'project37-staging.example.com'));
});

test('Project configuration normalization keeps environment metadata without secrets', () => {
  const config = normalizeProjectConfig({
    id: 'project37',
    name: 'project37',
    local: { path: 'C:/Sites/project37', url: 'http://project37.local' },
    staging: { connectionId: 'staging-main', remotePath: '/home/account/public_html/project37', url: 'https://project37-staging.example.com' },
    production: { connectionId: 'production-main', remotePath: '/home/prod/public_html/project37', url: 'https://project37.com' }
  });

  assert.equal(config.id, 'project37');
  assert.equal(config.local.url, 'http://project37.local');
  assert.equal(config.staging.connectionId, 'staging-main');
  assert.equal(config.production.url, 'https://project37.com');
  assert.equal(config.secretKeys.length, 0);
});

test('Project routing derives stable IDs and path keys from a remote site', () => {
  const site = {
    directory: '/home/account/public_html/project37',
    domain: 'https://project37-staging.example.com'
  };

  assert.equal(deriveProjectId(site), 'project37');
  assert.equal(projectRoute(site), '/home/account/public_html/project37');
});

test('deployment runs backup, file sync, database sync, URL replacement, verification, and history', async () => {
  const calls = [];
  const manager = new DeploymentManager({
    backupManager: { create: async ({ backupId }) => { calls.push('backup'); return { id: backupId }; } },
    fileTransferManager: { sync: async (request) => { calls.push(`files:${request.sourcePath}->${request.destinationPath}`); return { files: 3 }; } },
    databaseManager: { push: async () => { calls.push('database'); return { imported: true }; } },
    wpcliManager: { runProjectCommand: async ({ command, args }) => {
      calls.push(`${command}:${args.join(' ')}`);
      return { ok: true, stdout: 'https://staging.example.com', exitCode: 0 };
    } }
  });

  const result = await manager.run({
    id: 'project37',
    local: { path: 'C:/Sites/project37', url: 'http://project37.local' },
    staging: { remotePath: '/home/account/public_html/project37', url: 'https://staging.example.com' }
  }, { source: 'local', destination: 'staging' });

  assert.equal(result.status, 'success');
  assert.deepEqual(calls.slice(0, 3), ['backup', 'files:C:/Sites/project37->/home/account/public_html/project37', 'database']);
  assert.ok(calls.some((call) => call.startsWith('search-replace:')));
  assert.ok(calls.includes('cache:flush'));
  assert.ok(calls.includes('rewrite:flush'));
  assert.equal(manager.getHistory('project37').length, 1);
});

test('deployment is refused without a backup provider and records no history', async () => {
  const calls = [];
  const manager = new DeploymentManager({
    fileTransferManager: { sync: async () => { calls.push('files'); return { files: 3 }; } },
    databaseManager: { push: async () => { calls.push('database'); return { imported: true }; } }
  });
  const project = {
    id: 'project37',
    local: { path: 'C:/Sites/project37', url: 'http://project37.local' },
    staging: { remotePath: '/home/account/public_html/project37', url: 'https://staging.example.com' }
  };

  const preview = await manager.preview(project, { source: 'local', destination: 'staging' });
  assert.equal(preview.backup, false);
  assert.ok(preview.warnings.some((warning) => /backup/i.test(warning)));
  await assert.rejects(() => manager.run(project, { source: 'local', destination: 'staging' }), /No backup provider/);
  assert.deepEqual(calls, []);
  assert.equal(manager.getHistory('project37').length, 0);
});

test('deployment preview does not invent destination URLs', async () => {
  const manager = new DeploymentManager();
  const preview = await manager.preview({ id: 'project37', local: { url: 'http://project37.local' }, staging: {} });
  assert.deepEqual(preview.urlChanges, []);
  assert.ok(preview.warnings.some((warning) => /site URLs/.test(warning)));
});

test('remote managers refuse to act without a real implementation', async () => {
  const { SSHManager } = require('./ssh-manager');
  const { FileTransferManager } = require('./file-transfer-manager');
  const { WPCLIManager } = require('./wpcli-manager');
  const ssh = new SSHManager({ host: 'ssh.host.test' });

  await assert.rejects(() => ssh.testConnection(), /not implemented/);
  await assert.rejects(() => ssh.runCommand('ls'), /not implemented/);
  await assert.rejects(() => ssh.uploadFile('a', 'b'), /not implemented/);
  await assert.rejects(() => new FileTransferManager().sync({ sourcePath: 'a', destinationPath: 'b' }), /not implemented/);
  await assert.rejects(() => new WPCLIManager().runProjectCommand({ remotePath: '/srv', command: 'option' }), /not implemented/);
});

test('production deployment requires the project confirmation text', async () => {
  const manager = new DeploymentManager();
  await assert.rejects(() => manager.run({
    id: 'project37',
    staging: { path: '/tmp/staging', url: 'https://staging.example.com' },
    production: { path: '/tmp/production', url: 'https://project37.com' }
  }, { source: 'staging', destination: 'production' }), /type "project37" to confirm/);
});
