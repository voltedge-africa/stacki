// Goal: started for the desktop shell (`--shell`), the real server keeps the shell's contract (desktop/README.md,
// "What the server must do"): the launcher reads its ready line, it keeps its data where the launch keeps its lock,
// it attaches to the window, a later launch reaches it and brings the window forward, and closing the window stops
// it in order with nothing left running and the lock given back.
// Method: the real launcher as a program around the built server (dist/electron/serve.js) and a stub shell that
// speaks Neutralino's protocol and writes down the calls it took (test/helpers/fakeNeutralino.mts), in data folders
// of the test's own. No window opens. Every wait polls the state it is about.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import { DesktopRun } from '../../helpers/desktopRun.ts';
import { repoPath } from '../../helpers/sources.ts';
import { waitFor } from '../../helpers/waitFor.mts';

// The launcher's process groups and signals are POSIX's; the Windows paths have not been run (desktop/README.md).
const posix = test.skipIf(process.platform === 'win32');

/** A Webstudio whose server is the real one, with its secret key in a file so the person's keyring is not touched. */
function realServerRun(): { readonly desktop: DesktopRun; readonly calls: () => readonly string[] } {
  const callsFile = path.join(fs.mkdtempSync(path.join(fs.realpathSync(process.env['TMPDIR'] ?? '/tmp'), 'webstudio-shell-calls-')), 'calls.txt');
  const desktop = new DesktopRun({ WEBSTUDIO_SECRET_KEY: 'file', WEBSTUDIO_FAKE_SHELL_CALLS: callsFile });
  desktop.writeApp(desktop.app, '1.0.0', [process.execPath, repoPath('dist/electron/serve.js'), '--shell']);
  return {
    desktop,
    calls: () =>
      fs.existsSync(callsFile)
        ? fs
            .readFileSync(callsFile, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
        : [],
  };
}

function openRequest(origin: string, token: string, body: unknown): Promise<Response> {
  return fetch(`${origin}/shell/open`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
}

posix('the real server starts under the launcher, attaches to the window, takes a later launch and stops when the window closes', async () => {
  const { desktop, calls } = realServerRun();
  assert.equal(await desktop.launch(), 0, desktop.shownMessage());
  const { server, shell, origin, handOffToken } = desktop.running();
  // Its data is the launch's data folder, not the person's own: the key file it was told to keep is there.
  await waitFor({
    what: 'the server to keep its key in the data folder',
    read: () => fs.existsSync(path.join(desktop.data, 'secret-key.json')),
    until: (kept) => kept,
  });

  // A later launch with nothing to open asks for the window; the server answers before it does anything, then
  // brings the window forward. Asked again until the server has attached to the window: before that it has none.
  await waitFor({
    what: 'the window to be brought forward',
    read: async () => {
      assert.equal((await openRequest(origin, handOffToken, { kind: 'focus' })).status, 204);
      return calls();
    },
    until: (taken) => taken.includes('window.focus'),
  });
  // Without the token it is not a launch of ours.
  assert.equal((await openRequest(origin, 'wrong', { kind: 'focus' })).status, 401);

  // A second launch with a folder is handed to the running server: no second server starts.
  assert.equal(await desktop.launch(desktop.folder), 0);
  assert.equal(desktop.running().server.pid, server.pid);

  // The person clicks the close button: nothing holds the close, so the server stops in order.
  process.kill(shell.pid, 'SIGUSR2');
  await desktop.everythingEnded(server.pid, shell.pid);
  assert.equal(desktop.shownMessage(), '', 'an orderly stop shows no message');
});

posix('SIGTERM to the real server closes its window and gives the lock back', async () => {
  const { desktop, calls } = realServerRun();
  assert.equal(await desktop.launch(), 0, desktop.shownMessage());
  const { server, shell, origin, handOffToken } = desktop.running();
  await waitFor({
    what: 'the server to reach the window',
    read: async () => {
      await openRequest(origin, handOffToken, { kind: 'focus' });
      return calls();
    },
    until: (taken) => taken.includes('window.focus'),
  });
  process.kill(server.pid, 'SIGTERM');
  await desktop.everythingEnded(server.pid, shell.pid);
  assert.equal(desktop.shownMessage(), '');
});
