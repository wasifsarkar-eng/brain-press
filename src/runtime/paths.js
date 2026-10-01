const path = require('node:path');

function resolveRuntimePaths(userDataPath) {
  if (typeof userDataPath !== 'string' || userDataPath.trim() === '') {
    throw new TypeError('A user data directory is required.');
  }

  const root = path.join(path.resolve(userDataPath), 'BrainPress');
  const runtime = path.join(root, 'runtime');
  const data = path.join(root, 'data');

  return Object.freeze({
    root,
    php: path.join(runtime, 'php'),
    mariadb: path.join(runtime, 'mariadb'),
    wordpressCache: path.join(runtime, 'wordpress'),
    database: path.join(data, 'mariadb'),
    logs: path.join(data, 'logs'),
    config: path.join(data, 'config'),
    backups: path.join(root, 'backups'),
    cache: path.join(root, 'cache')
  });
}

module.exports = { resolveRuntimePaths };