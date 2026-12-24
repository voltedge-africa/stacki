#!/usr/bin/env node
// Stacki's entry point on the desktop: what the menu entry, a clicked `stacki://` link and a folder opened with Stacki
// all start. It starts the server and the window, or finds the ones that run, and ends (launch.mts says why).

import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';
import { isRunning, referenceTo, type ProcessReference } from '../bridge/processes.ts';
import { cleanUpAfterServer } from './afterServer.mts';
import { discardPreviousVersion } from './applyUpdate.mts';
import { defaultDataFolder, readAppFolder, type AppFolder } from '../bridge/appFolder.ts';
import { integrate } from './integration.mts';
import { launch } from './launch.mts';
import { parseLauncherArguments, type LauncherTask } from './launchArguments.mts';
import { showMessage } from './message.mts';

/** How long "restart to update" waits for the old server. It has closed its window by then, so nobody is kept waiting. */
const AFTER_MS_MAX = 30_000;
const AFTER_POLL_MS = 100;

async function main(): Promise<number> {
  const { task, appFolder, dataFolder } = parseLauncherArguments(process.argv.slice(2), process.cwd());
  const folder = appFolder ?? path.resolve(import.meta.dirname, '..');
  const data = dataFolder ?? defaultDataFolder(process.env, OPERATING_SYSTEM);
  if (task.kind === 'afterServer') {
    await cleanUpAfterServer(data);
    return 0;
  }
  const app = readAppFolder(folder);
  if (!app.ok) {
    await showMessage(`Stacki cannot start: ${app.error}`);
    return 1;
  }
  return task.kind === 'integrate' ? register(app.value, task.change) : await open(app.value, data, task);
}

function register(app: AppFolder, change: 'add' | 'remove'): number {
  const problem = integrate(app, change);
  if (problem !== undefined) {
    console.error(problem);
  }
  return problem === undefined ? 0 : 1;
}

async function open(app: AppFolder, dataFolder: string, task: Extract<LauncherTask, { kind: 'launch' }>): Promise<number> {
  if (task.afterPid !== undefined) {
    await waitForEnd(referenceTo(task.afterPid), AFTER_MS_MAX);
  }
  const outcome = await launch(app, dataFolder, task.request);
  switch (outcome.kind) {
    case 'started':
      discardPreviousVersion(app.folder);
      // An AppImage is a disk that is mounted while its first process runs, and the server and the window run from it.
      if (process.env['APPIMAGE'] !== undefined) {
        await waitForEnd(outcome.server, Infinity);
      }
      return 0;
    case 'handedOff':
      return 0;
    case 'updated': {
      const [program, ...args] = app.launcherCommand;
      spawn(program, [...args, ...process.argv.slice(2)], { detached: true, stdio: 'ignore' }).unref();
      return 0;
    }
    case 'interrupted':
      return outcome.exitCode;
    case 'failed':
      await showMessage(`Stacki could not start: ${outcome.reason}`);
      return 1;
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

async function waitForEnd(reference: ProcessReference, durationMsMax: number): Promise<void> {
  const deadlineMs = performance.now() + durationMsMax;
  while (isRunning(reference) && performance.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, AFTER_POLL_MS));
  }
}

process.exitCode = await main();
