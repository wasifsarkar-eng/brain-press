const fs = require('node:fs');
const path = require('node:path');

function deriveProjectId(source) {
  const base = typeof source === 'string'
    ? source
    : (source?.id || source?.name || source?.directory || source?.remotePath || source?.path || 'project');

  const resolved = String(base).trim();
  const lastSegment = resolved.split(/[\\/]/).filter(Boolean).pop() || resolved;
  return String(lastSegment)
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60) || 'project';
}

function projectRoute(site) {
  return String(site?.route || site?.remotePath || site?.directory || site?.path || '').trim();
}

function normalizeProjectConfig(project = {}) {
  const normalized = {
    id: project.id || deriveProjectId(project),
    name: String(project.name || project.id || 'project').trim() || 'project',
    local: { ...(project.local || {}) },
    staging: { ...(project.staging || {}) },
    production: { ...(project.production || {}) },
    secretKeys: []
  };

  if (!normalized.local.path && project.local?.path) normalized.local.path = project.local.path;
  if (!normalized.staging.connectionId && project.staging?.connectionId) normalized.staging.connectionId = project.staging.connectionId;
  if (!normalized.production.connectionId && project.production?.connectionId) normalized.production.connectionId = project.production.connectionId;

  if (!normalized.local.url && project.local?.url) normalized.local.url = project.local.url;
  if (!normalized.staging.url && project.staging?.url) normalized.staging.url = project.staging.url;
  if (!normalized.production.url && project.production?.url) normalized.production.url = project.production.url;

  return normalized;
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.from}::${item.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildUrlReplacements({ from, to }) {
  const source = String(from || '').trim();
  const target = String(to || '').trim();
  if (!source || !target) return [];

  const variants = new Set();
  const addVariant = (left, right) => {
    if (left && right) variants.add([left, right]);
  };

  addVariant(source, target);
  addVariant(source.replace(/\/$/, ''), target.replace(/\/$/, ''));
  addVariant(`${source.replace(/\/$/, '')}/`, `${target.replace(/\/$/, '')}/`);
  addVariant(source.replace(/^https?:\/\//i, ''), target.replace(/^https?:\/\//i, ''));
  addVariant(source.replace(/^https?:\/\//i, '').replace(/\/$/, ''), target.replace(/^https?:\/\//i, '').replace(/\/$/, ''));

  return dedupe([...variants].map(([fromValue, toValue]) => ({
    from: fromValue,
    to: toValue,
    match: 'wp search-replace'
  })));
}

class DeploymentManager {
  constructor({ logger, sshManager, wpcliManager, fileTransferManager, databaseManager, backupManager, historyPath, historyStore } = {}) {
    this.logger = logger;
    this.sshManager = sshManager;
    this.wpcliManager = wpcliManager;
    this.fileTransferManager = fileTransferManager;
    this.databaseManager = databaseManager;
    this.backupManager = backupManager;
    this.historyPath = historyPath;
    this.historyStore = historyStore || this.loadHistory();
  }

  async preview(project, options = {}) {
    const config = normalizeProjectConfig(project);
    const source = String(options.source || 'local').toLowerCase();
    const destination = String(options.destination || 'staging').toLowerCase();
    const includeDatabase = options.includeDatabase !== false;
    const scope = Array.isArray(options.scope) ? options.scope : ['plugins', 'themes', 'uploads'];
    const fromUrl = config[source]?.url;
    const toUrl = config[destination]?.url;
    const warnings = [];
    if (!fromUrl || !toUrl) warnings.push(`Set the ${source} and ${destination} site URLs so links can be rewritten.`);
    if (!this.canBackup()) warnings.push('No backup provider is configured; deployment will be refused.');

    return {
      project: config.id,
      source,
      destination,
      requireConfirmation: destination === 'production',
      includeDatabase,
      scope,
      backup: this.canBackup(),
      database: includeDatabase,
      urlChanges: buildUrlReplacements({ from: fromUrl, to: toUrl }),
      warnings,
      createdAt: new Date().toISOString()
    };
  }

  async run(project, options = {}) {
    const config = normalizeProjectConfig(project);
    const source = String(options.source || 'local').toLowerCase();
    const destination = String(options.destination || 'staging').toLowerCase();

    if (destination === 'production' && options.confirmationText !== config.id) {
      throw new Error(`To deploy to production, type "${config.id}" to confirm.`);
    }

    const preview = await this.preview(project, { ...options, source, destination });
    const sourceEnvironment = config[source];
    const destinationEnvironment = config[destination];
    if (!sourceEnvironment || !destinationEnvironment) {
      throw new Error(`Project ${config.id} is missing ${source} or ${destination} environment configuration.`);
    }

    const backupId = await this.createBackup(config, destination, options);
    const fileResult = await this.syncFiles(config, source, destination, preview.scope, options);
    const databaseResult = preview.includeDatabase
      ? await this.syncDatabase(config, source, destination, options)
      : { skipped: true };
    const urlResult = await this.replaceUrls(config, destination, { ...options, source });
    const verification = await this.verify(config, destination, options);
    const result = {
      project: config.id,
      source,
      destination,
      backupId,
      files: fileResult,
      database: databaseResult,
      urlReplacement: urlResult,
      verification,
      status: 'success',
      previews: preview,
      createdAt: new Date().toISOString()
    };

    this.logger?.info?.('deployment-run', result);
    this.recordHistory(result);
    return result;
  }

  canBackup() {
    return Boolean(this.backupManager?.create || this.databaseManager?.backup);
  }

  // Nothing is copied to an environment until a real backup of it exists.
  async createBackup(config, environment, options) {
    const backupId = `backup-${config.id}-${Date.now()}`;
    if (this.backupManager?.create) {
      const backup = await this.backupManager.create({ project: config, environment, backupId, options });
      return backup?.id || backupId;
    }
    if (this.databaseManager?.backup) {
      await this.databaseManager.backup({ project: config, environment, backupId, options });
      return backupId;
    }
    throw new Error(`No backup provider is configured, so PressDock will not deploy to ${environment}.`);
  }

  async syncFiles(config, source, destination, scope, options) {
    const sourcePath = config[source]?.path || config[source]?.remotePath;
    const destinationPath = config[destination]?.path || config[destination]?.remotePath;
    if (!sourcePath || !destinationPath) throw new Error('Both source and destination paths are required for file synchronization.');
    if (!this.fileTransferManager?.sync) throw new Error('File transfer is unavailable for this deployment.');
    return this.fileTransferManager.sync({
      sourcePath,
      destinationPath,
      scope,
      dryRun: Boolean(options.dryRun),
      source,
      destination,
      onProgress: options.onProgress
    });
  }

  async syncDatabase(config, source, destination, options) {
    if (!this.databaseManager) throw new Error('Database synchronization is unavailable for this deployment.');
    const request = { project: config, source, destination, options };
    if (this.databaseManager.push) return this.databaseManager.push(request);
    if (this.databaseManager.sync) return this.databaseManager.sync(request);
    throw new Error('Database synchronization is unavailable for this deployment.');
  }

  async replaceUrls(config, destination, options) {
    const source = String(config[options.source || 'local']?.url || '').trim();
    const target = String(config[destination]?.url || '').trim();
    if (!source || !target || source === target) return { skipped: true, replacements: [] };
    if (!this.wpcliManager?.runProjectCommand) throw new Error('WP-CLI is required for safe WordPress URL replacement.');
    const remotePath = config[destination]?.remotePath || config[destination]?.path;
    if (!remotePath) return { skipped: true, replacements: [] };
    const replacements = buildUrlReplacements({ from: source, to: target });
    const commands = [];
    for (const replacement of replacements.filter((entry) => entry.from.includes('://'))) {
      commands.push(await this.wpcliManager.runProjectCommand({
        remotePath,
        command: 'search-replace',
        args: [quoteArg(replacement.from), quoteArg(replacement.to), '--all-tables', '--skip-columns=guid', '--precise']
      }));
    }
    await this.wpcliManager.runProjectCommand({ remotePath, command: 'cache', args: ['flush'] });
    await this.wpcliManager.runProjectCommand({ remotePath, command: 'rewrite', args: ['flush'] });
    return { replacements, commands };
  }

  async verify(config, destination, options) {
    if (options.verify === false) return { skipped: true };
    const remotePath = config[destination]?.remotePath || config[destination]?.path;
    if (!remotePath || !this.wpcliManager?.runProjectCommand) return { skipped: true };
    const result = await this.wpcliManager.runProjectCommand({ remotePath, command: 'option', args: ['get', 'siteurl'] });
    if (result?.exitCode !== undefined && result.exitCode !== 0) throw new Error('WordPress verification failed after deployment.');
    return { ok: true, siteUrl: result?.stdout || null };
  }

  recordHistory(result) {
    this.historyStore.push({
      project: result.project,
      source: result.source,
      destination: result.destination,
      timestamp: result.createdAt,
      status: result.status,
      backupId: result.backupId,
      files: result.files,
      database: result.database
    });
    if (!this.historyPath) return;
    fs.mkdirSync(path.dirname(this.historyPath), { recursive: true });
    fs.writeFileSync(this.historyPath, JSON.stringify(this.historyStore, null, 2));
  }

  loadHistory() {
    if (!this.historyPath) return [];
    try {
      const history = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      return Array.isArray(history) ? history : [];
    } catch (error) {
      if (error.code !== 'ENOENT') this.logger?.warn?.('deployment-history-read-failed', { message: error.message });
      return [];
    }
  }

  getHistory(projectId) {
    return this.historyStore.filter((entry) => !projectId || entry.project === projectId);
  }
}

function quoteArg(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

module.exports = {
  DeploymentManager,
  buildUrlReplacements,
  normalizeProjectConfig,
  projectRoute,
  deriveProjectId
};
