// Goal: a panel's reads never put older data back: a write discards the reads
// already under way, a failed refresh keeps what is shown and says why, a new
// key shows nothing of the old one, a prewarm and an open read once, and an
// unmount interrupts the read.
// Method: the real usePanelData and connected-CMS cache are bundled and mounted
// in jsdom. Every read is a promise the test settles itself, so the order of
// answers is the test's to choose.

import { beforeAll, test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
global.window = dom.window;
global.document = dom.window.document;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');

let modules;
beforeAll(async () => {
  const outfile = repoPath('node_modules/.stacki-test/panel-reads.cjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  await esbuild.build({
    stdin: {
      contents: `export { createPanelCache, prewarmPanelCache, usePanelData } from './src/lib/usePanelData'; export { createRemoteCache } from './src/features/cms/remoteCmsCache';`,
      resolveDir: ROOT,
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom'],
    logLevel: 'silent',
  });
  modules = require(outfile);
});

// Reads the test answers, in the order asked.
function controlledReads() {
  const asked = [];
  const read = (signal) =>
    new Promise((resolve) => {
      asked.push({ signal, answer: (value) => resolve({ ok: true, value }), fail: (error) => resolve({ ok: false, error }) });
    });
  return { asked, read };
}

// An async act drains microtasks and React's work, so nothing waits on a clock.
const drained = (action = () => {}) => act(async () => void action());

function mountPanel(cache, read) {
  const root = createRoot(document.createElement('div'));
  const frames = [];
  let changed = () => {};
  const subscribe = (listener) => {
    changed = listener;
    return () => {};
  };
  function Panel({ project }) {
    const { state } = modules.usePanelData(cache, project, read, subscribe);
    frames.push({ project, state });
    return undefined;
  }
  return {
    open: (project) => drained(() => root.render(React.createElement(Panel, { project }))),
    change: () => drained(() => changed()),
    close: () => drained(() => root.unmount()),
    frames,
    state: () => frames.at(-1).state,
  };
}

test('a failed refresh keeps the ready data and shows the error', async () => {
  const cache = modules.createPanelCache();
  const { asked, read } = controlledReads();
  const panel = mountPanel(cache, read);
  await panel.open('/a');
  await drained(() => asked[0].answer('kept'));
  await panel.change();
  await drained(() => asked[1].fail('unreadable'));
  assert.deepEqual(panel.state(), { kind: 'ready', value: 'kept', refreshError: 'unreadable' });
  await panel.change();
  await drained(() => asked[2].answer('newer'));
  assert.deepEqual(panel.state(), { kind: 'ready', value: 'newer' });
  await panel.close();
});

test('a write during a revalidation keeps the written value', async () => {
  const cache = modules.createPanelCache();
  cache.set('/a', 'old');
  const { asked, read } = controlledReads();
  const panel = mountPanel(cache, read);
  await panel.open('/a');
  cache.set('/a', 'saved');
  await drained(() => asked[0].answer('old'));
  assert.deepEqual(cache.get('/a'), { kind: 'ready', value: 'saved' });
  assert.deepEqual(panel.state(), { kind: 'ready', value: 'saved' });
  await panel.close();
});

test('a new key shows nothing of the previous one', async () => {
  const cache = modules.createPanelCache();
  const { asked, read } = controlledReads();
  const panel = mountPanel(cache, read);
  await panel.open('/a');
  await drained(() => asked[0].answer('of a'));
  panel.frames.length = 0;
  await panel.open('/b');
  assert.ok(panel.frames.length > 0);
  assert.deepEqual(
    panel.frames.map((frame) => frame.state),
    panel.frames.map(() => ({ kind: 'loading' })),
  );
  assert.equal(asked[0].signal.aborted, false, 'a settled read has nothing to interrupt');
  await panel.close();
});

test('a panel opened during a prewarm shares its read', async () => {
  const cache = modules.createPanelCache();
  const { asked, read } = controlledReads();
  const prewarm = modules.prewarmPanelCache(cache, '/a', read);
  const panel = mountPanel(cache, read);
  await panel.open('/a');
  assert.equal(asked.length, 1);
  await drained(() => asked[0].answer('once'));
  await prewarm;
  assert.equal(asked.length, 1);
  assert.deepEqual(panel.state(), { kind: 'ready', value: 'once' });
  await panel.close();
});

test('unmount interrupts the read, unless another reader waits on it', async () => {
  const cache = modules.createPanelCache();
  const { asked, read } = controlledReads();
  const panel = mountPanel(cache, read);
  await panel.open('/a');
  await panel.close();
  assert.equal(asked[0].signal.aborted, true);
  await drained(() => asked[0].answer('late'));
  assert.equal(cache.get('/a'), undefined, 'an interrupted read keeps nothing');

  const prewarm = modules.prewarmPanelCache(cache, '/b', read);
  const second = mountPanel(cache, read);
  await second.open('/b');
  await second.close();
  assert.equal(asked[1].signal.aborted, false);
  await drained(() => asked[1].answer('prewarmed'));
  await prewarm;
  assert.deepEqual(cache.get('/b'), { kind: 'ready', value: 'prewarmed' });
});

test('connected CMS: a save during a revalidation keeps the saved document', async () => {
  const cache = modules.createRemoteCache(1);
  const { asked, read } = controlledReads();
  const answered = () => read().then((result) => (result.ok ? result : { ok: false, message: result.error }));
  const loading = cache.load('a', answered);
  await drained();
  cache.set('a', 'saved');
  const after = cache.load('a', answered);
  await drained();
  assert.equal(asked.length, 2, 'a load after the save does not share the older read');
  await drained(() => asked[1].answer('saved, read back'));
  // Evicted: the older read still answers with what replaced it, not with its own.
  cache.set('b', 'other');
  await drained(() => asked[0].answer('before the save'));
  assert.deepEqual(await loading, { ok: true, value: 'saved, read back' });
  assert.deepEqual(await after, { ok: true, value: 'saved, read back' });
  assert.equal(cache.get('a'), undefined, 'the older answer is not kept either');
});
