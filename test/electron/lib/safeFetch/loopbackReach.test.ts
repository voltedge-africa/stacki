// Goal: the production fetcher refuses this computer's own addresses until the program that runs it says it may
// reach them, and that is said before the first fetch or not at all. The allowance used to be read off the runtime
// (`process.versions.electron`), which made the headless server lose loopback reads without a word.
// Method: a local server, the production `safeFetch` from the build, and no seam: first without the allowance,
// then the allowance asked for too late. loopbackReachAllowed.test.ts is the other half, in a process of its own,
// because the fetcher keeps what it was made with.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'vite-plus/test';
import { allowLoopbackReach, safeFetch } from '#dist/electron/lib/safeFetch/safeFetch.js';

test('a program that never allowed it cannot reach loopback, and cannot change its mind after the first fetch', async (context) => {
  const local = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => new Promise<void>((resolve) => local.close(() => resolve())));
  const address = local.address();
  assert.ok(address !== null && typeof address === 'object');
  const outcome = await safeFetch({
    url: `http://127.0.0.1:${String(address.port)}/api`,
    expect: 'json',
    redirects: 'report',
    statuses: 'success',
    body: { mode: 'whole', bytesMax: 1024 },
    secretHeaders: [],
    reach: 'public-or-loopback',
    timeoutMs: 5000,
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok ? undefined : outcome.error.code, 'blocked-address');
  assert.throws(() => allowLoopbackReach(), /before the first fetch/);
});
