// Goal: the requests publishing sends itself give up after the same time as before: a review request after thirty
// seconds, a Cloudflare read after the discovery limit, each with its own answer.
// Method: a stand-in network that answers only by failing once its signal is aborted, so only the code's own time
// limit ends it. The review request's thirty seconds pass on fake timers; `AbortSignal.timeout`, which they do not
// drive, is routed through them. The Cloudflare limit is lowered in the object the code reads it from.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, vi, type TestContext } from 'vite-plus/test';
import { setToolPathHome } from '#dist/electron/lib/nodeTools.js';
import { discoverPublishing } from '#dist/electron/project/publishDiscovery.js';
import { openPublishReview } from '#dist/electron/project/publishReviewRequest.js';
import { DISCOVERY_LIMITS, parseDiscoveryRequest } from '#dist/shared/properties/publishDiscovery.js';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';

setToolPathHome(os.homedir());

const unanswered: typeof fetch = (_url, options) =>
  new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });

test('a review request that is never answered is given up after thirty seconds', async (context) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), milliseconds);
    return controller.signal;
  });
  context.onTestFinished(() => {
    timeout.mockRestore();
    vi.useRealTimers();
  });
  const input = { repository: 'owner/site', token: 'token-0123456789', base: 'main', branch: 'review', sha: 'a'.repeat(40) };
  let answered = false;
  const request = openPublishReview(input, unanswered).finally(() => {
    answered = true;
  });
  await vi.advanceTimersByTimeAsync(29_999);
  assert.equal(answered, false);
  await vi.advanceTimersByTimeAsync(1);
  const result = await request;
  assert.ok(!result.ok);
  assert.equal(result.error.messageRef?.key, 'publish.review.error.interrupted');
});

function signedInSite(context: TestContext): string {
  const root = longTemporaryFolder('webstudio-publish-requests-');
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const answer = `process.stdout.write(JSON.stringify({ type: 'oauth', token: 'token-0123456789' }));`;
  writeFileSync(path.join(bin, 'wrangler'), `#!${process.execPath}\n${answer}`);
  chmodSync(path.join(bin, 'wrangler'), 0o755);
  return root;
}

test('a Cloudflare read that is never answered is given up at the discovery limit', { skip: process.platform === 'win32' }, async (context) => {
  const root = signedInSite(context);
  const previous = DISCOVERY_LIMITS.timeoutMs;
  Reflect.set(DISCOVERY_LIMITS, 'timeoutMs', 3_000);
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(unanswered);
  context.onTestFinished(() => {
    network.mockRestore();
    Reflect.set(DISCOVERY_LIMITS, 'timeoutMs', previous);
  });
  const result = await discoverPublishing(root, parseDiscoveryRequest({ provider: 'cloudflare', account: 'account1' }));
  assert.equal(network.mock.calls.length, 1);
  assert.ok(result.kind === 'failed');
  assert.equal(result.reason, 'unknown');
});
