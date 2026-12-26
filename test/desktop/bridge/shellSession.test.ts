// Goal: the server can always stop, whatever its window is doing at that moment.
// Method: the real session against a fake Neutralino (test/helpers/fakeNeutralino.mts), with a small program in the place
// of the shell's process, since stopping really ends one. No window opens.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { onTestFinished, test } from 'vite-plus/test';
import { formatShellAddress } from '../../../desktop/bridge/launchProtocol.ts';
import { referenceTo } from '../../../desktop/bridge/processes.ts';
import { startShellSession, type ShellSession } from '../../../desktop/bridge/shellSession.ts';
import { startFakeNeutralino, type FakeNeutralino, type NativeCall } from '../../helpers/fakeNeutralino.mts';
import { alive } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const posix = test.skipIf(process.platform === 'win32');
/** Well under what a system waits before it kills a program that was told to stop, and under one unanswered call. */
const STOP_MS_MAX = 4_000;

interface Running {
  readonly fake: FakeNeutralino;
  readonly session: ShellSession;
  readonly shellPid: number;
}

async function runningSession(answer: (call: NativeCall) => unknown): Promise<Running> {
  const dataFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-session-'));
  const fake = await startFakeNeutralino({ answer });
  const shell = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { detached: true, stdio: 'ignore' });
  const { pid } = shell;
  assert.ok(pid !== undefined);
  onTestFinished(async () => {
    shell.kill('SIGKILL');
    await fake.close();
    fs.rmSync(dataFolder, { recursive: true, force: true });
  });
  const input = new PassThrough();
  const session = startShellSession({ input, onGone: () => undefined });
  input.write(formatShellAddress({ port: fake.port, shell: referenceTo(pid), dataFolder, window: { bounds: undefined, maximized: false }, launcher: [] }));
  await waitFor({ what: 'the window', read: () => session.bridge.isAttached(), until: (attached) => attached });
  return { fake, session, shellPid: pid };
}

async function requireStop({ session, shellPid }: Running): Promise<void> {
  const startedAtMs = performance.now();
  const deadline = new Promise<string>((resolve) => setTimeout(() => resolve('still stopping'), STOP_MS_MAX).unref());
  assert.equal(await Promise.race([session.end().then(() => 'stopped'), deadline]), 'stopped');
  assert.equal(alive(shellPid), false, 'the window has gone');
  assert.ok(performance.now() - startedAtMs < STOP_MS_MAX);
}

posix('it stops while the person has a file dialog open', async () => {
  const running = await runningSession(() => new Promise(() => undefined));
  const picked = running.session.bridge.pickFolder({ title: 'Open' });
  await waitFor({ what: 'the dialog', read: () => running.fake.calls.length, until: (count) => count === 1 });
  await requireStop(running);
  running.fake.drop(); // The program in the shell's place is not the fake, so its socket is closed by hand.
  assert.deepEqual(await picked, { ok: false, error: { kind: 'detached' } });
});

posix('it stops when the window no longer answers', async () => {
  await requireStop(await runningSession(() => new Promise(() => undefined)));
});
