// Goal: the folders are the ones Electron used for an app named "Stacki" on each platform, so existing settings and
// project lists are found, and the version is the one package.json states.
// Method: `appFolders` is given each platform's environment and compared with Electron's documented paths, written out
// in full. `appVersion` reads the repository's own package.json from the built module's place, and broken ones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { appFolders, appVersion } from '#dist/electron/host/node/runtimePaths.js';
import { repoPath } from '../../../helpers/sources.ts';

test('on Linux the folders follow the XDG variables, and the home folder without them', () => {
  const home = '/home/ada';
  assert.deepEqual(appFolders({ platform: 'linux', environment: {}, homeDirectory: home }), {
    userData: '/home/ada/.config/Stacki',
    cache: '/home/ada/.cache/Stacki',
    logs: '/home/ada/.config/Stacki/logs',
  });
  assert.deepEqual(appFolders({ platform: 'linux', environment: { XDG_CONFIG_HOME: '/data/config', XDG_CACHE_HOME: '/data/cache' }, homeDirectory: home }), {
    userData: '/data/config/Stacki',
    cache: '/data/cache/Stacki',
    logs: '/data/config/Stacki/logs',
  });
  // An empty or relative value counts as unset, as the XDG specification says.
  for (const value of ['', 'config']) {
    assert.equal(appFolders({ platform: 'linux', environment: { XDG_CONFIG_HOME: value }, homeDirectory: home }).userData, '/home/ada/.config/Stacki');
  }
});

test('on macOS they are in the Library folder', () => {
  assert.deepEqual(appFolders({ platform: 'darwin', environment: { XDG_CONFIG_HOME: '/elsewhere' }, homeDirectory: '/Users/ada' }), {
    userData: '/Users/ada/Library/Application Support/Stacki',
    cache: '/Users/ada/Library/Caches/Stacki',
    logs: '/Users/ada/Library/Logs/Stacki',
  });
});

test('on Windows they are in the roaming and local application data folders', () => {
  const environment = { APPDATA: 'D:\\Profiles\\ada\\Roaming', LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' };
  assert.deepEqual(appFolders({ platform: 'win32', environment, homeDirectory: 'C:\\Users\\ada' }), {
    userData: 'D:\\Profiles\\ada\\Roaming\\Stacki',
    cache: 'C:\\Users\\ada\\AppData\\Local\\Stacki\\Cache',
    logs: 'D:\\Profiles\\ada\\Roaming\\Stacki\\logs',
  });
  assert.equal(appFolders({ platform: 'win32', environment: {}, homeDirectory: 'C:\\Users\\ada' }).userData, 'C:\\Users\\ada\\AppData\\Roaming\\Stacki');
});

test('the version is package.json’s, and a package.json without one throws', (context) => {
  const manifest: unknown = JSON.parse(fs.readFileSync(repoPath('package.json'), 'utf8'));
  assert.equal(appVersion(), Reflect.get(Object(manifest), 'version'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-version-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const broken = path.join(folder, 'package.json');
  fs.writeFileSync(broken, '{"name":"stacki"}');
  assert.throws(() => appVersion(broken));
  assert.throws(() => appVersion(path.join(folder, 'missing.json')), /ENOENT/);
});
