const NOT_IMPLEMENTED = 'Remote SSH access is not implemented in this PressDock build yet.';

// Remote operations run only through an injected executor. Without one, every
// call fails instead of reporting a success that never reached a server.
class SSHManager {
  constructor({ host, port = 22, username = 'root', privateKeyPath, password, logger, executor } = {}) {
    this.host = String(host || '').trim();
    this.port = Number(port || 22);
    this.username = String(username || 'root').trim();
    this.privateKeyPath = privateKeyPath || null;
    this.password = password || null;
    this.logger = logger;
    this.executor = executor || null;
  }

  requireExecutor(method) {
    if (!this.executor?.[method]) throw new Error(NOT_IMPLEMENTED);
    return this.executor;
  }

  async testConnection() {
    if (!this.host) throw new Error('SSH host is required for remote deployment tasks.');
    return this.requireExecutor('testConnection').testConnection(this);
  }

  async runCommand(command, options = {}) {
    if (!this.host) throw new Error('SSH host is required before running remote commands.');
    const script = String(command || '').trim();
    if (!script) throw new Error('A remote command is required.');
    return this.requireExecutor('runCommand').runCommand(script, { ...options, manager: this });
  }

  async uploadFile(localPath, remotePath) {
    if (!localPath || !remotePath) throw new Error('Both source and destination path are required for file transfer.');
    return this.requireExecutor('uploadFile').uploadFile(localPath, remotePath, { manager: this });
  }

  async downloadFile(remotePath, localPath) {
    if (!localPath || !remotePath) throw new Error('Both remote and local path are required for file transfer.');
    return this.requireExecutor('downloadFile').downloadFile(remotePath, localPath, { manager: this });
  }
}

module.exports = { SSHManager, NOT_IMPLEMENTED };
