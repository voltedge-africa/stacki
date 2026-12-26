// Goal: however the server, the window or the launcher ends, nothing of them is left running and the lock is free.
// Method: the real launcher as a program, with a stub server and a stub shell (test/helpers/desktopRun.ts), each ended in
// every way it can be: by the person, by a signal, and by SIGKILL.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { test } from 'vite-plus/test';
import { lockFileIn } from '../../../desktop/bridge/instanceRecord.ts';
import { readWindowState } from '../../../desktop/bridge/windowState.ts';
import { DesktopRun } from '../../helpers/desktopRun.ts';
import { waitFor } from '../../helpers/waitFor.mts';

// The Windows paths have not been run (desktop/README.md).
const posix = test.skipIf(process.platform === 'win32');

/**
 * The notice, once it is there. The guard starts the message program after it has ended what was left, and that
 * program writes the notice after it has started: on a loaded computer the processes are gone before the notice is
 * written (it failed the gate once that way, and never alone). So the notice is waited for, not read at once.
 */
async function shownNotice(desktop: DesktopRun): Promise<string> {
  return waitFor({ what: 'the notice a crash shows', read: () => desktop.shownMessage(), until: (message) => message !== '', pollCountMax: 400 });
}

posix('closing the window ends everything and remembers where it was', async () => {
  const desktop = new DesktopRun({ STUB_SERVER_HELPER: '1' });
  await desktop.launch();
  await desktop.attached();
  const { server, shell } = desktop.running();
  const helper = await desktop.helperPid();
  process.kill(shell.pid, 'SIGUSR2');
  await desktop.everythingEnded(server.pid, shell.pid);
  assert.deepEqual(readWindowState(desktop.data), { bounds: { x: 40, y: 50, width: 1200, height: 800 }, maximized: false });
  assert.equal(desktop.shownMessage(), '');
  // The stub does not stop what it started when it closes in order, which is a server's own duty.
  process.kill(helper, 'SIGKILL');
});

posix('SIGTERM to the server is an orderly end', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  await desktop.attached();
  const { server, shell } = desktop.running();
  process.kill(server.pid, 'SIGTERM');
  await desktop.everythingEnded(server.pid, shell.pid);
  assert.equal(desktop.shownMessage(), '');
});

posix('a killed server takes its window and its own children with it, and the person is told', async () => {
  const desktop = new DesktopRun({ STUB_SERVER_HELPER: '1' });
  await desktop.launch();
  const { server, shell } = desktop.running();
  const helper = await desktop.helperPid();
  process.kill(server.pid, 'SIGKILL');
  await desktop.everythingEnded(server.pid, shell.pid, helper);
  assert.match(await shownNotice(desktop), /Webstudio stopped unexpectedly/);
});

// macOS reads the mark through `ps`, which has not been run (desktop/README.md).
test.runIf(process.platform === 'linux')('a killed server takes what it started in a group of its own with it', async () => {
  const desktop = new DesktopRun({ STUB_SERVER_HELPER: 'detached' });
  await desktop.launch();
  const { server, shell, mark } = desktop.running();
  assert.match(mark ?? '', /^[0-9a-f]{32}$/);
  const helper = await desktop.helperPid();
  process.kill(server.pid, 'SIGKILL');
  await desktop.everythingEnded(server.pid, shell.pid, helper);
});

test.runIf(process.platform === 'linux')('the person is told by the next program when the first one starts and cannot show anything', async () => {
  const desktop = new DesktopRun({ ZENITY_FAILS: '1' });
  await desktop.launch();
  const { server, shell } = desktop.running();
  process.kill(server.pid, 'SIGKILL');
  await desktop.everythingEnded(server.pid, shell.pid);
  assert.match(await shownNotice(desktop), /^--title Webstudio --error Webstudio stopped unexpectedly/);
});

posix('a killed window ends the server', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  await desktop.attached();
  const { server, shell } = desktop.running();
  process.kill(shell.pid, 'SIGKILL');
  await desktop.everythingEnded(server.pid, shell.pid);
});

posix('SIGTERM to a launcher that is still starting stops what it started', async () => {
  const desktop = new DesktopRun({ STUB_SERVER_HELPER: '1' });
  const launcher = desktop.start();
  const helper = await desktop.helperPid();
  const exit = new Promise((resolve) => launcher.once('exit', (code) => resolve(code)));
  launcher.kill('SIGTERM');
  // The signal can also come just after the launcher had handed over: then the app runs, as it should.
  const code = await exit;
  if (code !== 143) {
    process.kill(desktop.running().server.pid, 'SIGTERM');
    process.kill(helper, 'SIGKILL');
  }
  await desktop.everythingEnded(helper);
});

posix('a server that cannot start is reported with its own words, and leaves nothing', async () => {
  const desktop = new DesktopRun({ STUB_SERVER_FAILS: '1' });
  assert.equal(await desktop.launch(), 1);
  await desktop.everythingEnded();
  assert.match(desktop.shownMessage(), /could not start: the server ended before it was ready[^]*the stub was told to fail/);
});

posix('what a crash left behind is cleared by the next launch', async () => {
  const desktop = new DesktopRun();
  await desktop.launch();
  const first = desktop.running();
  const lock = fs.readFileSync(lockFileIn(desktop.data), 'utf8');
  process.kill(first.server.pid, 'SIGKILL');
  await desktop.everythingEnded(first.server.pid, first.shell.pid);
  fs.writeFileSync(lockFileIn(desktop.data), lock); // As if the computer had lost power before the guard ran.
  assert.equal(await desktop.launch(), 0);
  assert.notEqual(desktop.running().server.pid, first.server.pid);
});
