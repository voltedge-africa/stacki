// Goal: a page's `localStorage` and the preferences the server keeps are one set. The server's are in place before
// anything reads; what a browser had from before goes up the first time and never again, so a preference removed
// elsewhere does not come back; each change goes to the server once, together with the others of its moment, and is
// kept for later when the server is away; another page's change arrives here and is announced once.
// Methodology: the storage built over a stand-in for the browser's own, with a send the test answers or refuses and a
// timer it runs by hand. Negative space: entries that are not the app's, a storage that is full, a change this page
// made that is newer than the one arriving.
/* eslint-disable webstudio/no-null -- the browser's own Storage answers null for an absent entry, and its stand-in here must too. */
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type { PreferenceChange } from '#dist/shared/ipc/keptPreferences.js';
import type * as KeptStorageModule from '../../../src/ipc/transport/keptStorage.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const isModule = (value: unknown): value is typeof KeptStorageModule => typeof value === 'object' && value !== null && 'createKeptStorage' in value;
const loaded = loadRendererModule('src/ipc/transport/keptStorage.ts');
assert.ok(isModule(loaded));
const { createKeptStorage } = loaded;

/** The browser's own storage, as a map; `full` makes every write throw as a full one does. */
function browserStorage(entries: Readonly<Record<string, string>> = {}) {
  const map = new Map(Object.entries(entries));
  const state = { full: false };
  const real = {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (state.full) {
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  };
  return { map, real, state };
}

function world(own: Readonly<Record<string, string>>, kept: Readonly<Record<string, string>>) {
  const browser = browserStorage(own);
  const sent: (readonly PreferenceChange[])[] = [];
  const server = { away: false };
  const timers: (() => void)[] = [];
  const storage = createKeptStorage({
    real: browser.real,
    kept,
    send: (changes) => {
      if (server.away) {
        return Promise.reject(new Error('the server is away'));
      }
      sent.push(changes);
      return Promise.resolve();
    },
    schedule: (task) => timers.push(task),
  });
  const runTimers = async (): Promise<void> => {
    for (const task of timers.splice(0)) {
      task();
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  return { browser, sent, server, storage, runTimers };
}

const TAB = 'webstudio.settings.tab';
const WIDTH = 'webstudio.panel.width.left';

test('what the server keeps is in place at once, over what the browser had', () => {
  const { storage } = world({ [TAB]: 'general' }, { [TAB]: 'apps', [WIDTH]: '320' });
  assert.equal(storage.storage.getItem(TAB), 'apps');
  assert.equal(storage.storage.getItem(WIDTH), '320');
});

test('the first meeting sends what only the browser had; after it, what the server lacks was removed there', async () => {
  const first = world({ [WIDTH]: '280', 'someone.elses': 'x', 'webstudio.trace': 'edits' }, { [TAB]: 'apps' });
  await first.runTimers();
  assert.deepEqual(first.sent, [[{ key: WIDTH, value: '280' }]], 'only the app’s own preferences go up');
  assert.equal(first.storage.storage.getItem(WIDTH), '280');

  // The same browser again. Another client removed the width meanwhile.
  const second = world(Object.fromEntries(first.browser.map), { [TAB]: 'apps' });
  await second.runTimers();
  assert.deepEqual(second.sent, []);
  assert.equal(second.storage.storage.getItem(WIDTH), null);
  assert.equal(second.storage.storage.getItem('someone.elses'), 'x', 'an entry that is not the app’s is left alone');
  assert.equal(second.storage.storage.getItem('webstudio.trace'), 'edits', 'and so is a developer’s switch');
});

test('changes of one moment go up together, each key once with its last value', async () => {
  const { storage, sent, runTimers } = world({}, { [TAB]: 'apps' });
  storage.storage.setItem(WIDTH, '300');
  storage.storage.setItem(WIDTH, '301');
  storage.storage.setItem(TAB, 'apps');
  storage.storage.setItem('someone.elses', '1');
  storage.storage.removeItem(TAB);
  storage.storage.removeItem('webstudio.never.there');
  assert.deepEqual(sent, [], 'nothing is sent while the person drags');
  await runTimers();
  assert.deepEqual(sent, [[{ key: WIDTH, value: '301' }, { key: TAB }]]);
  await runTimers();
  assert.equal(sent.length, 1);
});

test('a server that is away is sent the changes when it is back, the newest of each', async () => {
  const { storage, sent, server, runTimers } = world({}, {});
  server.away = true;
  storage.storage.setItem(WIDTH, '300');
  storage.storage.setItem(TAB, 'apps');
  await runTimers();
  storage.storage.setItem(WIDTH, '340');
  server.away = false;
  storage.flush();
  assert.deepEqual(
    [...(sent[0] ?? [])].sort((left, right) => left.key.localeCompare(right.key)),
    [
      { key: WIDTH, value: '340' },
      { key: TAB, value: 'apps' },
    ],
  );
});

test('another page’s change arrives once, and never over a newer one of this page', () => {
  const { storage, sent } = world({}, { [TAB]: 'apps' });
  assert.deepEqual(storage.receive([{ key: TAB, value: 'general' }]), [{ key: TAB, oldValue: 'apps', newValue: 'general' }]);
  assert.deepEqual(storage.receive([{ key: TAB, value: 'general' }]), [], 'another tab of this browser had it already');
  assert.equal(storage.storage.getItem(TAB), 'general');
  storage.storage.setItem(WIDTH, '500');
  assert.deepEqual(storage.receive([{ key: WIDTH, value: '200' }]), []);
  assert.equal(storage.storage.getItem(WIDTH), '500');
  assert.deepEqual(storage.receive([{ key: TAB }]), [{ key: TAB, oldValue: 'general', newValue: undefined }]);
  assert.deepEqual(sent, [], 'what came from the server is not sent back');
});

test('a full storage throws to whoever wrote, as it always did, and nothing false is sent', async () => {
  const { storage, browser, sent, runTimers } = world({}, {});
  browser.state.full = true;
  assert.throws(() => storage.storage.setItem(WIDTH, '300'), /Quota/);
  await runTimers();
  assert.deepEqual(sent, []);
});
