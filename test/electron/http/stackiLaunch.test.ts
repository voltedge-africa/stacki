// Goal: the suites' browser harness does what the browser suites rely on (test/helpers/stacki.ts): launchStacki starts
// the server on ports the system gives and signs a headless browser in; an event the suite emits reaches the page, a
// call the page makes reaches the suite's host, a call the suite makes reaches the services; a page error fails
// `close` unless it was expected. mountInBrowser bundles a component, replays `window.avb` through the wire codec (an
// `undefined` property arrives as one), and fails `close` on a call it has no answer for.
// Method: launchStacki with no project (the start screen) and mountInBrowser on a small fixture component; every wait
// polls the state it is about. Skipped where no Chromium-family browser is installed (failed under
// STACKI_REQUIRE_BROWSER=1).
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { launchStacki, mountInBrowser } from '../../helpers/stacki.ts';
import { waitFor } from '../../helpers/waitFor.mts';

test('launchStacki: the page is signed in, and events, calls and errors cross between it and the suite', async (context) => {
  const stacki = await launchStacki(context);
  const { page } = stacki;
  assert.notEqual(stacki.server.port, 0);
  assert.equal(stacki.server.previewPort(), undefined, 'no project, so no site is proxied');
  assert.equal(await page.evaluate('location.origin'), stacki.server.url.origin);

  // From the suite to the page: an event the services would send.
  await page.evaluate(`(window.suiteSeen = [], window.avb.onUpdateState((event) => window.suiteSeen.push(event)), true)`);
  stacki.emit('update:state', { state: { kind: 'ready', version: '9.9.9' }, reveal: false });
  await page.waitUntil('the page heard the event', `window.suiteSeen.some((event) => event.state.version === '9.9.9')`);
  assert.ok(stacki.events().some((event) => event.channel === 'update:state'));

  // From the page to the host, and from the suite to the services.
  await page.evaluate(`window.avb.openExternal('https://example.com/from-the-page')`);
  assert.deepEqual(stacki.calls().opened, ['https://example.com/from-the-page']);
  assert.deepEqual(await stacki.invoke('update:read'), { kind: 'idle' });

  // An error the page did not catch fails the close; one the suite expected does not.
  await page.evaluate(`(setTimeout(() => { throw new Error('planted by the suite'); }), true)`);
  await waitFor({ what: 'the error was collected', read: () => page.errors(), until: (errors) => errors.length > 0 });
  await assert.rejects(stacki.close(), /planted by the suite/);
});

test('launchStacki: an expected error does not fail the close', async (context) => {
  const stacki = await launchStacki(context);
  await stacki.page.evaluate(`(console.error('expected by the suite'), true)`);
  await stacki.close({ expectedErrors: [/expected by the suite/] });
});

test('mountInBrowser: a component gets its replayed answers through the codec, and an unanswered call fails the close', async (context) => {
  const mounted = await mountInBrowser(context, {
    entry: path.resolve('test/fixtures/stackiLaunch/mountedEntry.tsx'),
    styles: ['src/features/style/tokens.css'],
    avbReplay: [
      { method: 'readNote', input: { id: 1 }, value: { text: 'the first note', missing: undefined } },
      { method: 'readNote', input: { id: 2 }, value: { text: 'the second note', missing: undefined } },
    ],
  });
  await mounted.load();
  await mounted.page.waitUntil('the first answer is shown', `document.querySelector('.mounted-note')?.textContent === 'the first note'`);
  await mounted.load('second');
  await mounted.page.waitUntil('the second answer is shown', `document.querySelector('.mounted-note')?.textContent === 'the second note'`);
  // The stylesheet was served with the page: its custom properties are on the root.
  assert.notEqual(await mounted.page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--color-bg-page').trim()`), '');
  await mounted.page.evaluate(`(window.avb.readNote({ id: 3 }).catch((error) => console.error(error.message)), true)`);
  await waitFor({ what: 'the unanswered call was reported', read: () => mounted.page.errors(), until: (errors) => errors.length > 0 });
  await assert.rejects(mounted.close(), /has no recorded answer/);
});
