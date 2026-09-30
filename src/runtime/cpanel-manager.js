const { deriveProjectId } = require('./deployment-manager');
const fs = require('node:fs');
const path = require('node:path');

class CPanelManager {
  constructor({ logger, cachePath } = {}) {
    this.logger = logger;
    this.cachePath = cachePath || null;
    this.connections = new Map();
  }

  registerConnection(id, connection) {
    this.connections.set(String(id), connection);
    return this.connections.get(String(id));
  }

  // Checks the connection details only; no request is made to the cPanel server.
  async connect(connection = {}) {
    const host = String(connection.host || '').trim();
    const user = String(connection.user || '').trim();
    const protocol = String(connection.protocol || 'https').trim();
    const port = Number(connection.port || 2083);

    const result = {
      ok: Boolean(host && user),
      verified: false,
      host,
      user,
      protocol,
      port,
      message: host && user
        ? 'cPanel connection details are complete. They have not been verified with the server.'
        : 'Missing cPanel host or username.'
    };

    if (result.ok) this.logger?.info?.('cpanel-connect', result);
    return result;
  }

  discoverSites(rawEntries = []) {
    let entries = Array.isArray(rawEntries) ? rawEntries : [];
    if (entries.length === 0 && this.cachePath) {
      try {
        const cached = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
        if (Array.isArray(cached.sites)) return cached.sites;
      } catch (error) {
        if (error.code !== 'ENOENT') this.logger?.warn?.('cpanel-discovery-cache-read-failed', { message: error.message });
      }
    }

    const sites = entries.slice(0, 500).map((entry, index) => {
      const directory = String(entry.directory || entry.remotePath || entry.path || `/home/account/public_html/project${index + 1}`).trim();
      const name = String(entry.name || entry.slug || directory.split(/[\\/]/).filter(Boolean).pop() || `project${index + 1}`).trim();
      return {
        id: deriveProjectId({ id: name, directory }),
        name,
        directory,
        remotePath: directory,
        domain: entry.domain || null,
        discoveredAt: new Date().toISOString(),
        wordPressDetected: Boolean(entry.wordPressDetected),
        cached: true,
        lazy: true
      };
    });
    if (this.cachePath) {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      fs.writeFileSync(this.cachePath, JSON.stringify({ version: 1, sites, cachedAt: new Date().toISOString() }, null, 2));
    }
    return sites;
  }

  inspectProject(site = {}) {
    const directory = String(site.directory || site.remotePath || site.path || '').trim();
    const id = deriveProjectId({ id: site.id || site.name, directory });
    return {
      id,
      directory,
      remotePath: directory,
      domain: site.domain || null,
      wordPressDetected: Boolean(site.wordPressDetected),
      wpcliAvailable: false,
      version: 'unknown',
      lastInspectedAt: new Date().toISOString(),
      database: null,
      notes: 'Project inspection is lazy and project-scoped.'
    };
  }
}

module.exports = { CPanelManager };