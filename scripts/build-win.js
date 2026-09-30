const path = require('node:path');

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The current Windows packaging configuration supports x64 only.');
}

const projectRoot = path.resolve(__dirname, '..');
const outputDirectory = process.argv[2] || 'release';
if (path.isAbsolute(outputDirectory)) throw new Error('Build output must be inside the project directory.');
const outputPath = path.resolve(projectRoot, outputDirectory);
const relativeOutput = path.relative(projectRoot, outputPath);
if (!relativeOutput || relativeOutput.startsWith('..') || path.isAbsolute(relativeOutput)) {
  throw new Error('Build output must be a child directory of the project.');
}

const nodeDirectory = path.dirname(process.execPath);
process.env.PATH = [nodeDirectory, process.env.PATH || ''].join(path.delimiter);
process.argv = [
  process.execPath,
  path.resolve(__dirname, '..', 'node_modules', 'electron-builder', 'cli.js'),
  '--win', 'nsis', 'portable', `-c.directories.output=${relativeOutput}`
];

require('../node_modules/electron-builder/cli.js');