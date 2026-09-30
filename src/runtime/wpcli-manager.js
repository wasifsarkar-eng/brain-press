class WPCLIManager {
  constructor({ executor, logger } = {}) {
    this.executor = executor || {
      runCommand: async () => { throw new Error('Remote WP-CLI is not implemented in this PressDock build yet.'); }
    };
    this.logger = logger;
  }

  async detect(remotePath) {
    const path = String(remotePath || '').trim();
    if (!path) throw new Error('A remote WordPress path is required to detect WP-CLI.');
    const commandResult = await this.executor.runCommand(`cd ${quote(path)} && wp --info`, { remotePath: path });
    if (commandResult?.exitCode !== undefined && commandResult.exitCode !== 0) {
      return { available: false, path, version: null, checkedAt: new Date().toISOString(), error: commandResult.stderr || 'WP-CLI was not found.' };
    }
    const result = {
      available: true,
      path,
      version: String(commandResult?.stdout || '').match(/WP-CLI\s+(\S+)/i)?.[1] || null,
      checkedAt: new Date().toISOString()
    };
    this.logger?.info?.('wpcli-detect', result);
    return result;
  }

  async runProjectCommand({ remotePath, command, args = [] }) {
    if (!remotePath) throw new Error('A remote WordPress path is required.');
    const commandText = String(command || '').trim();
    if (!commandText) throw new Error('A WP-CLI command is required.');
    const fullCommand = `cd ${quote(remotePath)} && wp ${commandText} ${args.join(' ')}`.trim();
    const result = await this.executor.runCommand(fullCommand, { remotePath });
    this.logger?.info?.('wpcli-run-project-command', { remotePath, command: commandText, result });
    return result;
  }
}

function quote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

module.exports = { WPCLIManager };