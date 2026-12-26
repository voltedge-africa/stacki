#!/usr/bin/env node
// The Apps API in the real desktop shell: the packaged app, its own launcher, server and WebKitGTK window, driven
// through the webview's inspector with the steps of the browser suite (test/helpers/appTour.ts).
//
//   node scripts/reports/shellApps.mts [--app=<app folder>] [--display=<:n>|private]
//
// Make the app first with `bun run app:package`. The window goes to an Xvfb of this script's own unless a display is
// named, so the person's screen and clipboard are not touched. Exits 0 when every step held, 1 when one did not, and
// gives up after three minutes; it ends only what it started. Not part of the gate: docs/browser-parity.md records it.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { installTourApp, runAppTour, type TourPage } from '../../test/helpers/appTour.ts';
import { makeSite } from '../../test/helpers/editorInBrowser.ts';
import { waitFor } from '../../test/helpers/waitFor.mts';
import { launchApp, requireAppFolder, startPrivateDisplay, type PrivateDisplay, type RunningApp } from './resource/appRun.mts';
import { inspectPage, type InspectedPage } from './resource/pageInspector.mts';

const RUN_MS_MAX = 175_000;
const INSPECTOR_MS_MAX = 20_000;
/** Looks at a state waited for, 50 ms apart: a minute, which covers the site's first start. */
const POLLS_MAX = 1_200;

const root = path.resolve(import.meta.dirname, '..', '..');

function defaultAppFolder(): string {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version: unknown = typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'version') : undefined;
  assert.ok(typeof version === 'string', 'package.json names a version');
  return path.join(root, 'release', 'desktop', `webstudio-${version}-${process.platform}-${process.arch}`);
}

/** A port nothing listens on now, for the webview's inspector. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert.ok(typeof address === 'object' && address !== null);
      server.close(() => resolve(address.port));
    });
  });
}

function tourPage(page: InspectedPage): TourPage {
  // Carried back as JSON, so a value reads as Chromium's does: WebKit would give an absent property as `null`.
  const evaluate = async (expression: string): Promise<unknown> => {
    const text = await page.evaluateAwaited(`Promise.resolve(${expression}).then((value) => JSON.stringify(value))`);
    const value: unknown = typeof text === 'string' ? JSON.parse(text) : undefined;
    return value;
  };
  return {
    page: { evaluate },
    until: async (what, expression) => {
      await waitFor({ what, read: () => evaluate(expression), until: (value) => value === true, pollCountMax: POLLS_MAX });
    },
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { app: { type: 'string' }, display: { type: 'string', default: 'private' } } });
  const startedAtMs = performance.now();
  const app = requireAppFolder(values.app ?? defaultAppFolder());
  const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-shell-apps-'));
  let display: PrivateDisplay | undefined = undefined;
  let running: RunningApp | undefined = undefined;
  let page: InspectedPage | undefined = undefined;
  try {
    display = values.display === 'private' ? await startPrivateDisplay() : undefined;
    const site = fs.realpathSync(makeSite(workFolder));
    installTourApp(site);
    const inspectPort = await freePort();
    running = await launchApp({ app, display: display?.display ?? values.display, workFolder, inspectPort, open: site });
    page = await inspectPage(inspectPort, INSPECTOR_MS_MAX);
    const engine = await page.evaluate('navigator.userAgent');
    console.log(`The shell's page: ${String(engine)}`);
    const missed = await runAppTour(tourPage(page), site, 'unreachable');
    assert.deepEqual(missed, [], 'every method of the Apps API was called');
    assert.equal(running.shownMessage(), '', 'the launcher reported no crash');
    console.log(`Passed: every method of the Apps API, in ${String(Math.round((performance.now() - startedAtMs) / 1000))} s.`);
  } finally {
    page?.close();
    try {
      await running?.stop();
    } finally {
      display?.close();
      fs.rmSync(workFolder, { recursive: true, force: true });
    }
  }
}

const tooLong = setTimeout(() => {
  console.error('Failed: the run took longer than three minutes.');
  process.exit(1);
}, RUN_MS_MAX);
try {
  await main();
} catch (error: unknown) {
  console.error('Failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  clearTimeout(tooLong);
}
