// The built headless server (dist/electron/serve.js) as a child process of plain Node, for suites that are its page.
//
// Hermetic: the server gets a data folder of its own and keeps its secret key in a file, so neither the person's
// settings nor their keyring is touched, and it takes any free port. The child is killed and its folder removed when
// the test ends, whatever the test did.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'vite-plus/test';

export interface ServeProcess {
  readonly child: ChildProcess;
  /** The launch link the server printed. */
  readonly url: URL;
  readonly handOffToken: string;
  /** Resolves with the exit code once the server has ended. */
  readonly exited: Promise<number | undefined>;
  /** When the child was started and when its ready line was read, on this process's clock. */
  readonly startedAtMs: number;
  readonly readyAtMs: number;
}

/** Starts the server on `project` (on the start screen without one), with its own data under `root` (removed with the test), and waits for its ready line. */
export async function startServeProcess(
  context: TestContext,
  place: {
    readonly root: string;
    readonly project?: string;
    /** The port to listen on; any free one when absent. A suite that starts the server twice at one address names it. */
    readonly port?: number;
    /** `kept`: `root` outlives this server, for the one started after it; whoever made it removes it. */
    readonly folder?: 'removed' | 'kept';
  },
): Promise<ServeProcess> {
  const environment: NodeJS.ProcessEnv = { ...process.env, WEBSTUDIO_DEV_SERVER_PORT: '0' };
  delete environment['ELECTRON_RUN_AS_NODE'];
  const startedAtMs = performance.now();
  const child = spawn(
    process.execPath,
    [
      path.resolve('dist/electron/serve.js'),
      ...(place.project === undefined ? [] : [place.project]),
      `--user-data=${path.join(place.root, 'data')}`,
      '--secret-key=file',
      `--port=${String(place.port ?? 0)}`,
    ],
    {
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let printed = '';
  let errors = '';
  let wake: () => void = () => undefined;
  child.stdout?.on('data', (chunk: Buffer) => {
    printed += chunk.toString('utf8');
    wake();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    errors += chunk.toString('utf8');
  });
  const exited = new Promise<number | undefined>((resolve) => {
    child.once('exit', (code) => {
      resolve(code ?? undefined);
      wake();
    });
  });
  context.onTestFinished(async () => {
    child.kill('SIGKILL');
    await exited;
    if (place.folder !== 'kept') {
      fs.rmSync(place.root, { recursive: true, force: true });
    }
  });
  // One pass per chunk of output; the ready line or the child's end is the bound.
  for (let ready = printed.includes('"webstudio-ready"'); !ready; ready = printed.includes('"webstudio-ready"')) {
    assert.ok(child.exitCode === null, `the server ended before it was ready:\n${errors}`);
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  const readyAtMs = performance.now();
  const line = printed.split('\n').find((candidate) => candidate.includes('"webstudio-ready"')) ?? '';
  const ready: unknown = JSON.parse(line);
  assert.ok(typeof ready === 'object' && ready !== null);
  const url: unknown = Reflect.get(ready, 'url');
  const handOffToken: unknown = Reflect.get(ready, 'handOffToken');
  assert.ok(typeof url === 'string' && typeof handOffToken === 'string');
  return { child, url: new URL(url), handOffToken, exited, startedAtMs, readyAtMs };
}
