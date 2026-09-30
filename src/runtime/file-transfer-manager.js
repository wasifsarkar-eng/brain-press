class FileTransferManager {
  constructor({ sshManager, transport, logger } = {}) {
    this.sshManager = sshManager;
    this.transport = transport || null;
    this.logger = logger;
  }

  async sync({ sourcePath, destinationPath, scope = ['plugins', 'themes'], dryRun = false, ...rest }) {
    const source = String(sourcePath || '').trim();
    const destination = String(destinationPath || '').trim();
    if (!source || !destination) throw new Error('Both source and destination paths are required for file synchronization.');
    if (!this.transport?.sync) throw new Error('File synchronization is not implemented in this PressDock build yet.');

    const result = await this.transport.sync({
      ...rest,
      sourcePath: source,
      destinationPath: destination,
      scope: Array.isArray(scope) ? scope : [scope],
      dryRun
    });
    this.logger?.info?.('file-transfer-sync', { source, destination, dryRun });
    return result;
  }
}

module.exports = { FileTransferManager };
