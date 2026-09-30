const assert = require('node:assert/strict');
const net = require('node:net');
const test = require('node:test');
const { allocatePort, isPortAvailable } = require('./ports');

test('port allocator skips a loopback port already in use', async (context) => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const occupiedPort = blocker.address().port;
  context.after(() => new Promise((resolve) => blocker.close(resolve)));

  assert.equal(await isPortAvailable(occupiedPort), false);
  const port = await allocatePort({ start: occupiedPort, end: occupiedPort + 1 });
  assert.equal(port, occupiedPort + 1);
});

test('port allocator rejects invalid ranges', async () => {
  await assert.rejects(allocatePort({ start: 80, end: 80 }), RangeError);
});