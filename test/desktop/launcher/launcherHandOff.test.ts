// Goal: one launch starts one server and one window, and every later one reaches them instead of starting its own.
// Method: the real launcher as a program, with a stub server and a stub shell (test/helpers/desktopRun.ts).

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import { DesktopRun } from '../../helpers/desktopRun.ts';
import { alive } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

// The Windows paths have not been run (desktop/README.md).
const posix = test.skipIf(process.platform === 'win32');

posix('a launch starts one server and one window, and ends', async () => {
  const desktop = new DesktopRun();
  assert.equal(await desktop.launch(), 0);
  const { server, shell } = desktop.running();
  assert.ok(alive(server.pid) && alive(shell.pid));
  await desktop.attached();
  assert.equal(desktop.shownMessage(), '');
});

posix('a second launch gives its folder or link to the first, and starts nothing', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  const first = desktop.running();
  assert.equal(await desktop.launch('stacki://open?folder=%2Fhome%2Fme'), 0);
  assert.equal(await desktop.launch(desktop.app), 0);
  assert.equal(await desktop.launch(), 0);
  assert.deepEqual(desktop.running(), first);
  const log = desktop.log();
  assert.ok(log.includes(JSON.stringify({ stub: 'asked', detail: { kind: 'link', link: 'stacki://open?folder=%2Fhome%2Fme' } })), log);
  assert.ok(log.includes(JSON.stringify({ stub: 'asked', detail: { kind: 'folder', folder: desktop.app } })), log);
  assert.ok(log.includes(JSON.stringify({ stub: 'asked', detail: { kind: 'focus' } })), log);
});

posix('the first launch’s own link reaches the server it started', async () => {
  const desktop = new DesktopRun();
  await desktop.launch('stacki://open?folder=%2Fsite');
  assert.match(desktop.log(), /"asked","detail":\{"kind":"link"/);
});

posix('two launches at the same moment make one instance', async () => {
  const desktop = new DesktopRun();
  assert.deepEqual(await Promise.all([desktop.launch(desktop.app), desktop.launch(desktop.folder), desktop.launch()]), [0, 0, 0]);
  assert.equal(desktop.log().split('stacki-ready').length, 2, 'one server became ready');
  assert.equal(desktop.log().split('"kind":"folder"').length, 3, 'and got both folders');
});

posix('a launch that finds a downloaded version puts it in place and starts it', async () => {
  const desktop = new DesktopRun();
  desktop.writeApp(path.join(`${desktop.app}.update`, 'ready'), '1.0.1');
  assert.equal(await desktop.launch('stacki://open?folder=%2Fsite'), 0);
  const log = await waitFor({ what: 'the new version to be asked', read: () => desktop.log(), until: (text) => text.includes('"asked"') });
  assert.match(log, /"kind":"link"/, 'what the launch was asked to open is not lost');
  await waitFor({ what: 'the old version to go', read: () => fs.existsSync(`${desktop.app}.previous`), until: (there) => !there });
  assert.match(fs.readFileSync(path.join(desktop.app, 'app.json'), 'utf8'), /"version":"1\.0\.1"/);
  assert.equal(fs.existsSync(`${desktop.app}.update`), false);
});

posix('a new version that does not start is taken out again, and the previous one starts', async () => {
  const desktop = new DesktopRun();
  // A server that ends at once: the version is complete on disk and cannot be started.
  desktop.writeApp(path.join(`${desktop.app}.update`, 'ready'), '1.0.1', [process.execPath, '-e', 'process.exit(3)']);
  assert.equal(await desktop.launch('stacki://open?folder=%2Fsite'), 0);
  assert.match(fs.readFileSync(path.join(desktop.app, 'app.json'), 'utf8'), /"version":"1\.0\.0"/);
  assert.equal(fs.readFileSync(`${desktop.app}.rejected`, 'utf8').trim(), '1.0.1');
  assert.deepEqual([fs.existsSync(`${desktop.app}.previous`), fs.existsSync(`${desktop.app}.update`)], [false, false]);
  assert.ok(alive(desktop.running().server.pid));
  await waitFor({ what: 'the link to reach the old version', read: () => desktop.log(), until: (log) => log.includes('"kind":"link"') });
});

posix('"restart to update" comes back as a new instance once the old one has ended', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  await waitFor({ what: 'the window', read: () => desktop.log(), until: (log) => log.includes('"kind":"focus"') });
  const { server } = desktop.running();
  process.kill(server.pid, 'SIGUSR2');
  await waitFor({ what: 'the new instance', read: () => desktop.instance()?.server.pid, until: (pid) => pid !== undefined && pid !== server.pid });
  assert.equal(alive(server.pid), false);
  assert.equal(desktop.shownMessage(), '');
});

posix('a server that is there and does not answer is replaced, not joined by a second one', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  const { server, shell } = desktop.running();
  process.kill(server.pid, 'SIGSTOP');
  assert.equal(await desktop.launch('stacki://open?folder=%2Fsite'), 0);
  assert.notEqual(desktop.running().server.pid, server.pid);
  assert.deepEqual([alive(server.pid), alive(shell.pid)], [false, false]);
  assert.match(desktop.log(), /"kind":"link"/);
});
