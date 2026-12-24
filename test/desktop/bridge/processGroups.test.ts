// Goal: ending a process group takes as long as its programs take to end, and no longer.
// Method: real processes. A parent that never collects its ended children leaves zombies, as a busy system does for a
// while; the kernel still answers signals for those although nothing of them runs.

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { onTestFinished, test } from 'vite-plus/test';
import { isRunning, referenceTo, stopProcessGroup } from '../../../desktop/bridge/processes.ts';
import { alive } from '../../helpers/processTree.ts';

const posix = test.skipIf(process.platform === 'win32');
/** Under the grace a group gets, which is what a wait for a zombie would use up. */
const PROMPT_MS_MAX = 2_000;

function program(code: string): ChildProcess {
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  onTestFinished(() => void child.kill('SIGKILL'));
  return child;
}

/** The pid a program writes as its first output. */
async function writtenPid(child: ChildProcess): Promise<number> {
  assert.ok(child.stdout !== null);
  const { stdout } = child;
  return await new Promise((resolve) => stdout.once('data', (chunk: Buffer) => resolve(Number(chunk.toString()))));
}

posix('a group whose last member is a zombie has ended', async () => {
  // The parent blocks for good right after it started the child, so it never collects it.
  const parent = program(`
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { detached: true, stdio: 'ignore' });
    require('node:fs').writeSync(1, String(child.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);`);
  const pid = await writtenPid(parent);
  const reference = referenceTo(pid);
  assert.ok(isRunning(reference));
  const startedAtMs = performance.now();
  await stopProcessGroup(reference);
  const durationMs = performance.now() - startedAtMs;
  assert.equal(alive(pid), false);
  assert.ok(process.kill(-pid, 0), 'the kernel still knows the group, or this shows nothing');
  assert.ok(durationMs < PROMPT_MS_MAX, `it took ${Math.round(durationMs)} ms`);
});

posix('a group that does not end when asked is killed, with every member', async () => {
  const leader = program(`
    process.on('SIGTERM', () => undefined);
    const member = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => undefined); setInterval(() => undefined, 1000); process.stdout.write('ready')"], { stdio: ['ignore', 'pipe', 'ignore'] });
    member.stdout.once('data', () => process.stdout.write(String(member.pid)));`);
  const member = await writtenPid(leader);
  assert.ok(leader.pid !== undefined);
  await stopProcessGroup(referenceTo(leader.pid));
  assert.deepEqual([alive(leader.pid), alive(member)], [false, false]);
});
