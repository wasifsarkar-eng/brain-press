const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const yauzl = require('yauzl');

const MAX_ARCHIVE_EXPANSION = 2 * 1024 * 1024 * 1024;
const MAX_ENTRY_SIZE = 1024 * 1024 * 1024;

function resolveEntryPath(root, entryName) {
  if (typeof entryName !== 'string' || entryName.includes('\0') || entryName.includes('\\')) {
    throw new Error('ZIP contains an invalid path.');
  }
  if (path.posix.isAbsolute(entryName) || /^[a-zA-Z]:/.test(entryName)) {
    throw new Error('ZIP contains an absolute path.');
  }
  const segments = entryName.split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('ZIP contains a path traversal entry.');
  }
  const destination = path.resolve(root, ...segments);
  const relative = path.relative(root, destination);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('ZIP entry resolves outside its extraction directory.');
  }
  return { destination, isDirectory: entryName.endsWith('/') };
}

function entryType(entry) {
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return mode & 0o170000;
}

function openZip(archivePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, {
      lazyEntries: true,
      autoClose: true,
      decodeStrings: true,
      strictFileNames: true,
      validateEntrySizes: true
    }, (error, zipFile) => {
      if (error) reject(error);
      else resolve(zipFile);
    });
  });
}

async function extractZip(archivePath, destinationRoot) {
  const root = path.resolve(destinationRoot);
  fs.mkdirSync(root, { recursive: true });
  const zipFile = await openZip(archivePath);

  return new Promise((resolve, reject) => {
    let complete = false;
    let expandedSize = 0;
    const writtenPaths = new Set();

    function fail(error) {
      if (complete) return;
      complete = true;
      zipFile.close();
      reject(error);
    }

    zipFile.once('error', fail);
    zipFile.once('end', () => {
      if (complete) return;
      complete = true;
      resolve();
    });

    zipFile.on('entry', (entry) => {
      if (complete) return;
      let resolved;
      try {
        resolved = resolveEntryPath(root, entry.fileName);
        const type = entryType(entry);
        if (type === 0o120000) throw new Error('ZIP symlinks are not permitted.');
        if (![0, 0o100000, 0o040000].includes(type)) throw new Error('ZIP contains a special file.');
        if (!resolved.isDirectory && type === 0o040000) throw new Error('ZIP directory entry is not a directory.');
        if (!resolved.isDirectory && entry.uncompressedSize > MAX_ENTRY_SIZE) throw new Error('ZIP entry exceeds the safe size limit.');
        expandedSize += entry.uncompressedSize;
        if (expandedSize > MAX_ARCHIVE_EXPANSION) throw new Error('ZIP exceeds the safe total expansion limit.');
        if (writtenPaths.has(resolved.destination)) throw new Error('ZIP contains duplicate paths.');
        writtenPaths.add(resolved.destination);
      } catch (error) {
        fail(error);
        return;
      }

      if (resolved.isDirectory) {
        try {
          fs.mkdirSync(resolved.destination, { recursive: true });
          zipFile.readEntry();
        } catch (error) {
          fail(error);
        }
        return;
      }

      try {
        fs.mkdirSync(path.dirname(resolved.destination), { recursive: true });
      } catch (error) {
        fail(error);
        return;
      }

      zipFile.openReadStream(entry, (error, readStream) => {
        if (error) {
          fail(error);
          return;
        }
        const writeStream = fs.createWriteStream(resolved.destination, { flags: 'wx' });
        pipeline(readStream, writeStream)
          .then(() => zipFile.readEntry())
          .catch(fail);
      });
    });

    zipFile.readEntry();
  });
}

module.exports = { extractZip, resolveEntryPath };