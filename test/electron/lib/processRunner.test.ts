// Goal: the process runner (electron/lib/processRunner.ts) never leaves a process behind, however a run ends, and
// says how it ended with a typed error.
// Method: real processes. The command is Node running a script that starts a grandchild sharing its output (as a
// shell does with npm); both refuse SIGTERM, then write their ids to a file, so only the escalation to SIGKILL can
// end them. The test ends the run each way there is (time, interruption, a closed project or quit, a kill of the
// agent setup's pipe, its own exit) and asks the system what still runs. The install on open is driven through
// DependencyInstalls with a run that hangs the same way.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { Effect, Fiber } from 'effect';
import { test, vi, type TestContext } from 'vite-plus/test';
import { spawnSupervisedPipeProcess } from '#dist/electron/handlers/ai/agentSetup.js';
import {
  captureProcess,
  goneWithin,
  killAllProcessesNow,
  processesRunning,
  runProcess,
  runProcessResult,
  runToResult,
  stopAllProcesses,
  type ProcessSpec,
} from '#dist/electron/lib/processRunner.js';
import { DependencyInstalls } from '#dist/electron/project/dependencies/dependencyInstalls.js';
import { RUN_CANCELLED, runCreateCommand } from '#dist/electron/project/starter.js';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { alive, startedTree } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

// Records both ids once the grandchild refuses SIGTERM too.
const GRANDCHILD = `
process.on('SIGTERM', () => {});
require('node:fs').writeFileSync(process.argv[1], JSON.stringify([process.ppid, process.pid]));
setInterval(() => {}, 1000);
`;
const STUBBORN_TREE = `
process.on('SIGTERM', () => {});
require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(GRANDCHILD)}, process.argv[1]], { stdio: 'inherit' });
setInterval(() => {}, 1000);
`;

function folderFor(context: TestContext): string {
  const folder = longTemporaryFolder('webstudio-process-runner-');
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return folder;
}

function node(script: string, args: readonly string[] = [], timeoutMs = 60_000): ProcessSpec {
  return { command: process.execPath, args: ['-e', script, ...args], env: process.env, input: 'none', timeoutMs, outputCharsMax: 1000 };
}

function assertGone(processIds: readonly number[]): void {
  assert.deepEqual(processIds.map(alive), [false, false], 'nothing of the run is left');
}

test('a run past its time is a timeout, and a tree that ignores SIGTERM is killed', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const running = runProcessResult(node(STUBBORN_TREE, [idsFile], 2_000));
  const processIds = await startedTree(idsFile);
  const result = await running;
  assert.equal(result.ok ? 'ok' : result.error._tag, 'ProcessTimeoutError');
  assertGone(processIds);
  assert.equal(processesRunning(), 0);
});

test('interrupting the effect stops the whole tree before the interruption settles', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const fiber = Effect.runFork(runProcess(node(STUBBORN_TREE, [idsFile])));
  const processIds = await startedTree(idsFile);
  await Effect.runPromise(Fiber.interrupt(fiber));
  assertGone(processIds);
  assert.equal(processesRunning(), 0);
});

test('a non-zero exit is a typed error with the newest end of what was printed', async () => {
  const script = `process.stdout.write('x'.repeat(5000)); process.stderr.write('why it failed', () => process.exit(3));`;
  const result = await runProcessResult(node(script));
  assert.ok(!result.ok);
  assert.ok(result.error._tag === 'ProcessExitError');
  assert.equal(result.error.exitCode, 3);
  assert.equal(result.error.stderr, 'why it failed');
  assert.ok(result.error.output.length <= 1000, 'captured output is bounded');
});

test('a program that is not there is a spawn error naming the code', async () => {
  const result = await runProcessResult({ ...node(''), command: path.join('no', 'such', 'program') });
  assert.ok(!result.ok);
  assert.ok(result.error._tag === 'ProcessSpawnError');
  assert.equal(result.error.code, 'ENOENT');
});

test('a failure is tried again only as often as asked', async (context) => {
  const marks = path.join(folderFor(context), 'marks');
  const script = `require('node:fs').appendFileSync(process.argv[1], 'x'); process.exit(1);`;
  const result = await runProcessResult({ ...node(script, [marks]), retry: { timesMax: 2, delayMs: 1 } });
  assert.equal(result.ok, false);
  assert.equal(fs.readFileSync(marks, 'utf8'), 'xxx');
});

test('a run that already was cancelled starts nothing', async (context) => {
  const mark = path.join(folderFor(context), 'mark');
  const result = await runProcessResult(node(`require('node:fs').writeFileSync(process.argv[1], '')`, [mark]), { signal: AbortSignal.abort() });
  assert.equal(result.ok ? 'ok' : result.error._tag, 'ProcessCancelledError');
  assert.equal(fs.existsSync(mark), false);
});

test('closing or quitting stops a running command, and later runs still start', async (context) => {
  const folder = folderFor(context);
  const idsFile = path.join(folder, 'ids.json');
  const running = runCreateCommand(process.execPath, ['-e', STUBBORN_TREE, idsFile], folder);
  const rejected = assert.rejects(running, new Error(RUN_CANCELLED));
  const processIds = await startedTree(idsFile);
  // A wait shorter than the grace: what a quit does when a program will not end.
  await stopAllProcesses({ waitMs: 200 });
  await rejected;
  assertGone(processIds);
  assert.equal(await runCreateCommand(process.execPath, ['-e', `process.stdout.write('next')`], folder), 'next');
});

test('a stop that is late kills only the runs it was stopping, never one started after it', async (context) => {
  const folder = folderFor(context);
  const idsFile = path.join(folder, 'ids.json');
  const stubborn = runCreateCommand(process.execPath, ['-e', STUBBORN_TREE, idsFile], folder);
  const rejected = assert.rejects(stubborn, new Error(RUN_CANCELLED));
  const processIds = await startedTree(idsFile);
  // The stubborn tree outlasts this wait, so the stop ends late and kills; the next project's run starts meanwhile.
  const stopping = stopAllProcesses({ waitMs: 300 });
  const next = runCreateCommand(process.execPath, ['-e', `setTimeout(() => process.stdout.write('survived'), 800)`], folder);
  await stopping;
  await rejected;
  assertGone(processIds);
  assert.equal(await next, 'survived');
});

test('closing the project stops the dependency install it started', async (context) => {
  const folder = folderFor(context);
  const idsFile = path.join(folder, 'ids.json');
  const installs = new DependencyInstalls({
    notify: () => undefined,
    changed: () => assert.fail('a stopped install changed nothing'),
    detect: () => 'npm',
    check: () => ({ kind: 'needs-install', need: 'missing', first: 'astro' }),
    run: (_manager, _arguments, directory, onLog, options) => runCreateCommand(process.execPath, ['-e', STUBBORN_TREE, idsFile], directory, onLog, options),
  });
  installs.ensure(folder);
  const processIds = await startedTree(idsFile);
  await stopAllProcesses();
  await installs.settled(folder);
  assertGone(processIds);
  assert.equal(installs.state(folder)?.kind, 'failed');
});

test('killing an agent setup process stops what it started', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const child = spawnSupervisedPipeProcess({ command: process.execPath, args: ['-e', STUBBORN_TREE, idsFile] }, process.env);
  const exited = new Promise<number>((resolve) => child.onExit(resolve));
  const processIds = await startedTree(idsFile);
  child.kill();
  assert.equal(await exited, -1);
  assertGone(processIds);
});

test('a grandchild left behind by a command that succeeded is stopped too', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const script = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
spawn(process.execPath, ['-e', ${JSON.stringify(GRANDCHILD)}, process.argv[1]], { stdio: 'inherit' }).unref();
const wait = setInterval(() => { if (fs.existsSync(process.argv[1])) { clearInterval(wait); process.exit(0); } }, 20);
`;
  const running = runProcessResult(node(script, [idsFile]));
  const [, grandchild] = await startedTree(idsFile);
  assert.equal((await running).ok, true);
  assert.ok(grandchild !== undefined);
  await waitFor({ what: 'the grandchild to end', read: () => alive(grandchild), until: (running) => !running });
});

// Gone from the process table once the runner's own process has collected it, and so has heard of its exit.
async function collected(processId: number): Promise<void> {
  const listed = (): boolean => {
    try {
      return process.kill(processId, 0);
    } catch {
      return false;
    }
  };
  await waitFor({ what: 'the program to end', read: listed, until: (running) => !running });
}

const IDLE = `setInterval(() => {}, 1000);`;

/** Starts an idle grandchild, records both ids, and ends with `exitCode`. */
function leaving(stdio: 'ignore' | 'inherit', exitCode: number): string {
  return `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}], { stdio: '${stdio}' });
require('node:fs').writeFileSync(process.argv[1], JSON.stringify([process.pid, child.pid]));
child.unref();
process.exitCode = ${exitCode};
`;
}

test('a run with its own lifetime outlives a closed project and a quit, and only its caller ends it', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const cancel = new AbortController();
  const running = runProcessResult({ ...node(STUBBORN_TREE, [idsFile]), lifetime: 'run' }, { signal: cancel.signal });
  const processIds = await startedTree(idsFile);
  assert.equal(processesRunning(), 0, 'it is not the app’s to count or wait for');
  await stopAllProcesses({ waitMs: 200 });
  killAllProcessesNow();
  assert.deepEqual(processIds.map(alive), [true, true]);
  cancel.abort();
  const result = await running;
  assert.equal(result.ok ? 'ok' : result.error._tag, 'ProcessCancelledError');
  assertGone(processIds);
});

test('kept leftovers that let go of the pipes are left running after the program ends', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const result = await runProcessResult({ ...node(leaving('ignore', 0), [idsFile]), leftovers: 'keep' });
  assert.equal(result.ok, true);
  const [, grandchild] = await startedTree(idsFile);
  assert.ok(grandchild !== undefined);
  context.onTestFinished(() => {
    if (alive(grandchild)) {
      process.kill(grandchild, 'SIGKILL');
    }
  });
  assert.equal(alive(grandchild), true);
});

test('a run that gave a wait for held output leaves the holder running and does not wait for its time limit', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const result = await runProcessResult({ ...node(leaving('inherit', 3), [idsFile]), leftovers: 'keep', heldOutputMs: 200 });
  assert.ok(!result.ok && result.error._tag === 'ProcessExitError');
  assert.equal(result.error.exitCode, 3);
  const [, grandchild] = await startedTree(idsFile);
  assert.ok(grandchild !== undefined);
  context.onTestFinished(() => {
    if (alive(grandchild)) {
      process.kill(grandchild, 'SIGKILL');
    }
  });
  assert.equal(alive(grandchild), true);
});

// Windows cannot reach a grandchild once its parent has ended, so only the other platforms assert it is gone.
test(
  'a kept leftover that holds the pipes to the time limit is stopped, and the error says how the program ended',
  { skip: process.platform === 'win32' },
  async (context) => {
    const idsFile = path.join(folderFor(context), 'ids.json');
    const result = await runProcessResult({ ...node(leaving('inherit', 3), [idsFile], 5_000), leftovers: 'keep' });
    assert.ok(!result.ok && result.error._tag === 'ProcessTimeoutError');
    assert.deepEqual(result.error.exited, { exitCode: 3 });
    const processIds = await startedTree(idsFile);
    assertGone(processIds);
  },
);

test('captured output is limited in bytes, and a character split between reads comes out whole', async () => {
  // Three bytes a character, so reads of the pipe end inside one.
  const spec = {
    command: process.execPath,
    args: ['-e', `process.stdout.write('€'.repeat(100000))`],
    env: process.env,
    input: 'none',
    timeoutMs: 60_000,
  } as const;
  const whole = await runToResult(captureProcess(spec, 300_000));
  assert.ok(whole.ok);
  assert.equal(whole.value.stdout, '€'.repeat(100_000));
  const over = await runToResult(captureProcess(spec, 299_999));
  assert.ok(!over.ok);
  assert.equal(over.error.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
});

// The wait for held output runs past the time limit; the program itself ended well within it.
test('a program that exited cleanly is not timed out or cancelled by the cleanup after it', { skip: process.platform === 'win32' }, async (context) => {
  for (const end of ['limit', 'close'] as const) {
    const idsFile = path.join(folderFor(context), 'ids.json');
    const running = runProcessResult({ ...node(leaving('inherit', 0), [idsFile], end === 'limit' ? 2_000 : 60_000), leftovers: 'keep', heldOutputMs: 3_000 });
    const [processId, grandchild] = await startedTree(idsFile);
    assert.ok(processId !== undefined);
    assert.ok(grandchild !== undefined);
    context.onTestFinished(() => {
      if (alive(grandchild)) {
        process.kill(grandchild, 'SIGKILL');
      }
    });
    if (end === 'close') {
      await collected(processId);
      await stopAllProcesses({ waitMs: 10_000 });
    }
    assert.equal((await running).ok, true, end);
  }
});

// What the provider queries rely on: as with `execFile`, the exit code is the answer once the limit has passed.
test('a captured program that exited cleanly has succeeded, though its output was held to the time limit', async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const spec = { ...node(leaving('inherit', 0), [idsFile], 2_000), leftovers: 'keep' } as const;
  const captured = await runToResult(captureProcess(spec, 1_000));
  assert.ok(captured.ok);
  const [, grandchild] = await startedTree(idsFile);
  assert.ok(grandchild !== undefined);
  context.onTestFinished(() => {
    if (alive(grandchild)) {
      process.kill(grandchild, 'SIGKILL');
    }
  });
});

// What holds the output may be out of a stop's reach, so a caller is told the program itself had already ended.
test('a cancel after the program ended says how it ended, and one before does not', async (context) => {
  for (const after of [true, false]) {
    const idsFile = path.join(folderFor(context), 'ids.json');
    const cancel = new AbortController();
    const script = after ? leaving('inherit', 3) : STUBBORN_TREE;
    const running = runProcessResult({ ...node(script, [idsFile]), leftovers: 'keep', graceMs: 0 }, { signal: cancel.signal });
    const [processId] = await startedTree(idsFile);
    assert.ok(processId !== undefined);
    if (after) {
      await collected(processId);
    }
    cancel.abort();
    const result = await running;
    assert.ok(!result.ok && result.error._tag === 'ProcessCancelledError');
    assert.deepEqual(result.error.exited, after ? { exitCode: 3 } : undefined);
  }
});

test('a closed project passed over after a clean exit leaves the caller’s own cancel heard', { skip: process.platform === 'win32' }, async (context) => {
  const idsFile = path.join(folderFor(context), 'ids.json');
  const cancel = new AbortController();
  // Neither the limit nor the wait for held output ends this run before the test does.
  const running = runProcessResult({ ...node(leaving('inherit', 0), [idsFile]), leftovers: 'keep', heldOutputMs: 60_000 }, { signal: cancel.signal });
  const [processId, grandchild] = await startedTree(idsFile);
  assert.ok(processId !== undefined);
  assert.ok(grandchild !== undefined);
  await collected(processId);
  const stopping = stopAllProcesses({ waitMs: 60_000 });
  cancel.abort();
  const result = await running;
  await stopping;
  assert.equal(result.ok ? 'ok' : result.error._tag, 'ProcessCancelledError');
  assert.equal(alive(grandchild), false);
});

test('the taskkill and the program it stops share one wait', async (context) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  context.onTestFinished(() => void vi.useRealTimers());
  const killer = new EventEmitter();
  let outcome: string | undefined;
  const waited = runToResult(goneWithin(killer, Effect.never, 1_000)).then((result) => {
    outcome = result.ok ? result.value : 'failed';
  });
  await vi.advanceTimersByTimeAsync(900);
  killer.emit('exit', 0);
  assert.equal(outcome, undefined);
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(outcome, 'running', 'the wait did not start over when taskkill answered');
  await waited;
});
