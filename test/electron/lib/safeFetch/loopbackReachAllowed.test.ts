// Goal: Desktop's services reach a developer's local API under plain Node as they do under Electron: the allowance
// is the program's own statement (`allowLoopbackReach`), not a fact about the runtime.
// Method: this suite runs under Node, where `process.versions.electron` is not set. A local server, the production
// `safeFetch` from the build with the allowance given first, and a request that asks for loopback and one that
// does not.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'vite-plus/test';
import { allowLoopbackReach, safeFetch, type SafeFetchRequestInput } from '#dist/electron/lib/safeFetch/safeFetch.js';

test('once allowed, a request that asks for loopback reaches it, and one that does not is still refused', async (context) => {
  assert.equal(process.versions['electron'], undefined, 'this suite proves the rule where Electron is absent');
  const local = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => new Promise<void>((resolve) => local.close(() => resolve())));
  const address = local.address();
  assert.ok(address !== null && typeof address === 'object');
  allowLoopbackReach();
  const request = (reach: SafeFetchRequestInput['reach']): SafeFetchRequestInput => ({
    url: `http://127.0.0.1:${String(address.port)}/api`,
    expect: 'json',
    redirects: 'report',
    statuses: 'success',
    body: { mode: 'whole', bytesMax: 1024 },
    secretHeaders: [],
    reach,
    timeoutMs: 5000,
  });
  const reached = await safeFetch(request('public-or-loopback'));
  assert.equal(reached.ok, true, reached.ok ? '' : reached.error.code);
  const refused = await safeFetch(request('public'));
  assert.equal(refused.ok ? undefined : refused.error.code, 'blocked-address');
});
