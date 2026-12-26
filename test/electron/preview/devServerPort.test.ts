// Goal: a suite that asks for port 0 gets a port the system has free, and everybody else keeps the project's own.
// Method: the function is called with a stand-in environment, and the port it answers is listened on.

import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'vite-plus/test';
import { devServerPortStart } from '#dist/electron/preview/devServerPort.js';

test('without the ask, the search starts where the caller says', async () => {
  assert.equal(await devServerPortStart({}, () => 45_123), 45_123);
});

test('asked for port 0, the system chooses a free port', async () => {
  const port = await devServerPortStart({ WEBSTUDIO_DEV_SERVER_PORT: '0' }, () => assert.fail('the project’s port is not asked for'));
  assert.ok(port > 0);
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => server.close(resolve));
});
