const net = require('node:net');

function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
        resolve(false);
      } else {
        reject(error);
      }
    });
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen({ host, port, exclusive: true });
  });
}

async function allocatePort({ start = 8000, end = 8999, host = '127.0.0.1', excluded = [] } = {}) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end > 65535 || start > end) {
    throw new RangeError('A valid unprivileged port range is required.');
  }

  const excludedPorts = new Set(excluded);
  for (let port = start; port <= end; port += 1) {
    if (!excludedPorts.has(port) && await isPortAvailable(port, host)) return port;
  }

  throw new Error(`No available port was found in the range ${start}-${end}.`);
}

module.exports = { allocatePort, isPortAvailable };