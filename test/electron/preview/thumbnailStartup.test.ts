// Goal: opening a project cancels its competing thumbnail startup, including
// work waiting for a port, and a platform with no page to photograph in starts
// nothing. Mock project discovery and run a disposable child process so
// cancellation proves that a real process group is stopped.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test, vi } from 'vite-plus/test';
import { Thumbnails } from '#dist/electron/handlers/thumbnails.js';
import nodeTools from '#dist/electron/lib/nodeTools.js';
import projectFiles from '#dist/electron/project/projectFiles.js';
import serverChecks from '#dist/electron/preview/devServerChecks.js';

// Both startups below are cancelled before a page is loaded, so the platform's photographer is never reached.
const neverPhotographs = async () => {
  throw new Error('A cancelled thumbnail must not photograph a page');
};

test('opening a project cancels active and queued thumbnail startups', async (context) => {
  vi.spyOn(projectFiles, 'hasDependencies').mockImplementation(() => true);
  vi.spyOn(nodeTools, 'findFreePort').mockImplementation(async () => 54321);
  vi.spyOn(serverChecks, 'serverAlive').mockImplementation(async () => false);
  const children: ReturnType<typeof spawn>[] = [];
  const launches: (readonly string[])[] = [];
  let announce: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    announce = resolve;
  });
  vi.spyOn(nodeTools, 'spawnAstroServer').mockImplementation((_project: string, _binary: string, argumentsList: readonly string[]) => {
    launches.push(argumentsList);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    announce();
    return child;
  });
  context.onTestFinished(() => {
    for (const child of children) {
      nodeTools.stopProcessTree(child);
    }
  });
  const thumbnails = new Thumbnails({
    devServers: { current: () => undefined },
    userDataPath: () => '/unused',
    photograph: neverPhotographs,
  });
  const active = thumbnails.capture('/project');
  const queued = thumbnails.capture('/another');
  await started;
  const child = children[0];
  assert.ok(child);
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
  thumbnails.noteProjectOpened();
  await exited;
  assert.deepEqual(await active, { ok: false, error: 'skipped' });
  assert.deepEqual(await queued, { ok: false, error: 'skipped' });
  assert.equal(launches.length, 1);
  assert.ok(launches[0]?.includes('--ignore-lock'));
});

test('closing during thumbnail port lookup prevents server startup', async () => {
  vi.spyOn(projectFiles, 'hasDependencies').mockImplementation(() => true);
  let release: (port: number) => void = () => {};
  let announce: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const port = new Promise<number>((resolve) => {
    release = resolve;
  });
  vi.spyOn(nodeTools, 'findFreePort').mockImplementation(() => {
    announce();
    return port;
  });
  const spawned = vi.spyOn(nodeTools, 'spawnAstroServer').mockImplementation(() => {
    throw new Error('A cancelled thumbnail must not start a server');
  });
  const thumbnails = new Thumbnails({
    devServers: { current: () => undefined },
    userDataPath: () => '/unused',
    photograph: neverPhotographs,
  });
  const active = thumbnails.capture('/project');
  await started;
  thumbnails.stop();
  release(54321);
  assert.deepEqual(await active, { ok: false, error: 'skipped' });
  assert.equal(spawned.mock.calls.length, 0);
});

test('a platform that cannot photograph a page starts no server for a picture', async () => {
  vi.spyOn(projectFiles, 'hasDependencies').mockImplementation(() => true);
  const spawned = vi.spyOn(nodeTools, 'spawnAstroServer').mockImplementation(() => {
    throw new Error('No server is worth starting when nothing can photograph it');
  });
  const thumbnails = new Thumbnails({
    devServers: { current: () => undefined },
    userDataPath: () => '/unused',
    photograph: undefined,
  });
  const result = await thumbnails.capture('/project');
  assert.equal(result.ok, false);
  assert.equal(spawned.mock.calls.length, 0);
});
