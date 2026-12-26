// Goal: file notifications describe real lifecycle changes without reporting saves as creation.
// Method: mutate an isolated project, turn the monitor's debounce on a test clock, wait for the
// real watcher's notifications, and check silence on baseline and close.
import assert from 'node:assert/strict';
import { test, vi } from 'vite-plus/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from '../../helpers/waitFor.mts';
import { createAstroFileMonitor } from '#dist/electron/project/astroFileMonitor.js';
import { watchProject } from '#dist/electron/project/projectWatcher.js';
import { list, pathText, record } from '#dist/shared/core/boundary.js';
import { parseAstroFileChanges, type AstroFileChange } from '#dist/shared/properties/astroFileChanges.js';

test('Baseline, add, atomic save, directory rename, delete, and close', (context) => {
  vi.useFakeTimers();
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-astro-notices-'));
  const directory = path.join(root, 'src/components');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'Existing.astro'), '<p>Existing</p>');
  const changes: AstroFileChange[] = [];
  const monitor = createAstroFileMonitor(root, (events) => changes.push(...events));
  context.onTestFinished(() => {
    monitor.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  monitor.request();
  vi.advanceTimersByTime(250);
  assert.deepEqual([...changes], []);
  const file = path.join(directory, 'New.astro');
  fs.writeFileSync(file, '<p>New</p>');
  monitor.request();
  monitor.request();
  vi.advanceTimersByTime(250);
  assert.deepEqual([...changes], [{ kind: 'added', file: 'src/components/New.astro' }]);
  changes.length = 0;
  fs.writeFileSync(file + '.tmp', '<p>Edited</p>');
  fs.renameSync(file + '.tmp', file);
  monitor.request();
  vi.advanceTimersByTime(250);
  assert.deepEqual([...changes], []);
  fs.renameSync(directory, path.join(root, 'src/renamed'));
  monitor.request();
  vi.advanceTimersByTime(250);
  assert.equal(changes.filter((change) => change.kind === 'added').length, 2);
  assert.equal(changes.filter((change) => change.kind === 'removed').length, 2);
  changes.length = 0;
  fs.rmSync(path.join(root, 'src/renamed'), { recursive: true });
  monitor.request();
  vi.advanceTimersByTime(250);
  assert.equal(changes.length, 2);
  assert.ok(changes.every((change) => change.kind === 'removed'));
  changes.length = 0;
  fs.writeFileSync(path.join(root, 'src/Late.astro'), '<p>Late</p>');
  monitor.request();
  monitor.close();
  vi.advanceTimersByTime(250);
  assert.deepEqual([...changes], []);
});

test('Desktop watcher reports additions and removals once', async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-watch-notices-'));
  fs.mkdirSync(path.join(root, 'src'));
  const changes: AstroFileChange[] = [];
  const channels: string[] = [];
  const watcher = watchProject({
    projectPath: root,
    isSelfWrite: () => true,
    noteExternalChange: () => {},
    notePageMayHaveChanged: () => {},
    scheduleThumb: () => {},
    mediaPattern: /\.png$/,
    send: (channel, input) => {
      channels.push(channel);
      const value = record(input);
      if (channel === 'fs:changed' && value['astroChanges'] !== undefined) {
        changes.push(...parseAstroFileChanges(value['astroChanges']));
      }
    },
  });
  context.onTestFinished(() => {
    watcher.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'src/Own.astro');
  fs.writeFileSync(file, '<p>Created in Webstudio</p>');
  await waitForChanges(changes, 1);
  assert.deepEqual([...changes], [{ kind: 'added', file: 'src/Own.astro' }]);
  channels.length = 0;
  fs.writeFileSync(file, '<p>Edited in Webstudio</p>');
  await waitFor({ what: 'the edit announced', read: () => channels.length, until: (count) => count > 0 });
  assert.equal(changes.length, 1);
  fs.unlinkSync(file);
  await waitForChanges(changes, 2);
  assert.deepEqual(
    [...changes],
    [
      { kind: 'added', file: 'src/Own.astro' },
      { kind: 'removed', file: 'src/Own.astro' },
    ],
  );
});

test('Desktop watcher reconciles empty page folders without Astro files', async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-folder-notices-'));
  fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true });
  const notifications: unknown[] = [];
  let watcherReady = false;
  const watcher = watchProject({
    projectPath: root,
    isSelfWrite: () => false,
    noteExternalChange: () => {},
    notePageMayHaveChanged: () => {},
    scheduleThumb: () => {},
    mediaPattern: /\.png$/,
    send: (channel, value) => {
      if (channel === 'css:changed') {
        watcherReady = true;
      }
      if (channel === 'fs:changed') {
        notifications.push(value);
      }
    },
  });
  context.onTestFinished(() => {
    watcher.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForWatcher(root, () => watcherReady);
  const folder = path.join(root, 'src/pages/empty');
  fs.mkdirSync(folder);
  await waitForFolderNotification(notifications, folder);
  notifications.length = 0;
  fs.rmdirSync(folder);
  await waitForFolderNotification(notifications, folder);
});

async function waitForWatcher(root: string, ready: () => boolean): Promise<void> {
  // FSEvents starts asynchronously. Observe a real event before testing directory routing.
  let attempt = 0;
  await waitFor({
    what: 'the filesystem watcher ready',
    read: () => {
      // Leave time for the notification debounce between readiness probes.
      if (attempt % 10 === 0) {
        fs.writeFileSync(path.join(root, 'src/watch-ready.css'), `/* ${attempt} */`);
      }
      attempt += 1;
      return ready();
    },
    until: (isReady) => isReady,
  });
}

async function waitForFolderNotification(notifications: readonly unknown[], folder: string): Promise<void> {
  // FSEvents may also report parent directories; wait for the specific folder's event.
  await waitFor({
    what: `a notification for ${folder}`,
    read: () => notifications.some((value) => list(pathText)(record(value)['files']).includes(folder)),
    until: (seen) => seen,
  });
}

async function waitForChanges(changes: readonly AstroFileChange[], count: number): Promise<void> {
  // FSEvents delivery can lag while the full suite saturates the machine.
  await waitFor({ what: `${count} file notifications`, read: () => changes.length, until: (length) => length >= count });
}
