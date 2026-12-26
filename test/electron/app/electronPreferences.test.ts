// Goal: the first start of the server copies what a person had arranged in the Electron app into `preferences.json`,
// once, and a later start never brings an old value back over a change made since.
// Method: a 1.4.x profile written by Electron itself (test/fixtures/electronProfile) is copied into a temporary folder
// that stands in for the data folder; the preference store is made over it twice, with a change between.

import { afterEach, test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPreferenceStore } from '#dist/electron/app/preferenceStore.js';

const PROFILE = path.resolve('test/fixtures/electronProfile/Local Storage');
const folders: string[] = [];

afterEach(() => {
  folders.splice(0).forEach((folder) => fs.rmSync(folder, { recursive: true, force: true }));
});

function dataFolder(options: { readonly profile: 'electron' | 'none' }): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-preferences-'));
  folders.push(folder);
  if (options.profile === 'electron') {
    fs.cpSync(PROFILE, path.join(folder, 'Local Storage'), { recursive: true });
  }
  return folder;
}

// A clock whose timer never fires: a suite writes by flushing, as a program that is ending does.
const start = (folder: string) => createPreferenceStore({ now: () => 0, setTimer: () => 0, clearTimer: () => undefined }, () => folder);
const written = (folder: string): string => fs.readFileSync(path.join(folder, 'preferences.json'), 'utf8');

const COPIED = {
  'webstudio.locale': 'fr',
  'webstudio.panelWidth': '420',
  'webstudio-recent': 'old',
  'webstudio.draft': 'héllo wörld — 日本語 🚀',
};

test('the first start copies the Electron app’s preferences and writes them', () => {
  const folder = dataFolder({ profile: 'electron' });
  const store = start(folder);
  // The newest value wins, a removed entry stays removed, and what the app does not keep stays behind.
  assert.deepEqual(Object.fromEntries(store.all()), COPIED);
  assert.deepEqual(JSON.parse(written(folder)), { format: 1, values: Object.fromEntries(store.all()) });
});

test('a second start keeps the later changes', () => {
  const folder = dataFolder({ profile: 'electron' });
  const first = start(folder);
  first.all();
  first.keep([{ key: 'webstudio.locale', value: 'de' }, { key: 'webstudio-recent' }]);
  first.flush();
  const second = start(folder).all();
  assert.equal(second.get('webstudio.locale'), 'de');
  assert.equal(second.has('webstudio-recent'), false);
});

test('a damaged preferences file is not replaced by the old app’s values', () => {
  const folder = dataFolder({ profile: 'electron' });
  fs.writeFileSync(path.join(folder, 'preferences.json'), '{');
  assert.equal(start(folder).all().size, 0);
  assert.equal(start(folder).all().size, 0);
});

test('a computer that never ran the Electron app starts empty and writes nothing', () => {
  const folder = dataFolder({ profile: 'none' });
  assert.equal(start(folder).all().size, 0);
  assert.equal(fs.existsSync(path.join(folder, 'preferences.json')), false);
});

test('a database that cannot be read is passed over', () => {
  const folder = dataFolder({ profile: 'electron' });
  const database = path.join(folder, 'Local Storage', 'leveldb');
  const table = fs.readdirSync(database).find((name) => name.endsWith('.ldb'));
  assert.ok(table !== undefined);
  fs.writeFileSync(path.join(database, table), 'not a table');
  // What the log holds is still read: the second launch changed the panel's width.
  assert.equal(start(folder).all().get('webstudio.panelWidth'), '420');
});
