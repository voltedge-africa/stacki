// Goal: each suite runs in the lane its needs call for, and the lanes hold their limits: a suite that drives a headless
// browser is in the `browser` lane, one that starts Electron in the `electron` lane, a timing suite alone; a lane with
// no suite (the `electron` lane, since the browser suites left Electron) leaves the configuration whole; and the pool
// never runs more browser commands at once than its browser cap.
// Method: the lane of every suite in the tree is read as the gate reads it (testDiscovery.ts), and the configuration
// is built for a selection without an Electron suite (testConfig.mts). For the cap, real processes run in the pool
// (testPool.ts): each browser command notes its start in a shared file, waits until as many as the cap allows have
// started (or every one left has), holds a short bounded window in which a pool that broke its cap would start another,
// and notes the most it saw running.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { discoverTestFiles, laneOf, suitesFor } from '#dist/scripts/gate/testDiscovery.js';
import { parseBrowserJobs, POOL_LIMITS, runTestPool, type TestCommand } from '#dist/scripts/gate/testPool.js';
import { TEST_RUN_FOLDER, writeSelection } from '#dist/scripts/gate/testRun.js';
import { toRecord } from '#dist/shared/core/record.js';
import { testConfig } from '../../../scripts/gate/testConfig.mts';

const root = path.resolve('.');
const suites = suitesFor(discoverTestFiles(root));

test('a suite that drives a browser is in the browser lane; one that names nothing of the kind is in the pool', () => {
  const lane = (file: string) => {
    const suite = suites.find((candidate) => candidate.file === file);
    assert.ok(suite !== undefined, file);
    return laneOf(root, suite);
  };
  assert.equal(lane('test/electron/http/browserEditor.test.ts'), 'browser');
  assert.equal(lane('test/electron/http/webstudioLaunch.test.ts'), 'browser');
  assert.equal(lane('test/renderer/cms/sheetSourceChromium.test.ts'), 'browser');
  assert.equal(lane('test/electron/host/node/headlessCapture.test.ts'), 'browser');
  assert.equal(lane('test/electron/handlers/projectScale.test.ts'), 'alone');
  assert.equal(lane('test/electron/http/editorServer.test.ts'), 'pool');
  assert.equal(lane('test/scripts/gate/testLanes.test.ts'), 'pool', 'naming the entries in a string does not count');
});

test('a selection with no Electron suite leaves the electron lane empty and the configuration whole', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-lanes-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  writeSelection(folder, ['test/electron/http/browserEditor.test.ts', 'test/electron/http/editorServer.test.ts']);
  const projects: unknown = testConfig({ ...process.env, [TEST_RUN_FOLDER]: folder }).projects;
  assert.ok(Array.isArray(projects));
  const included = Object.fromEntries(
    projects.map((project: unknown) => {
      const configuration = toRecord(toRecord(project)?.['test']);
      return [String(configuration?.['name']), configuration?.['include']];
    }),
  );
  assert.deepEqual(included, {
    pool: ['test/electron/http/editorServer.test.ts'],
    electron: [],
    browser: ['test/electron/http/browserEditor.test.ts'],
    alone: [],
  });
});

test('the browser cap defaults to a few, never more than the jobs, and refuses nonsense', () => {
  assert.equal(parseBrowserJobs(undefined, 16), POOL_LIMITS.browserJobsDefault);
  assert.equal(parseBrowserJobs(undefined, 2), 2);
  assert.equal(parseBrowserJobs('3', 16), 3);
  assert.throws(() => parseBrowserJobs('0', 16), /Browser jobs must be at least 1/);
  assert.throws(() => parseBrowserJobs('two', 16), /--browser-jobs expects a whole number/);
});

test('the pool runs at most its browser cap of browser commands at once, and other commands beside them', async (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-browser-cap-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const log = path.join(folder, 'log');
  fs.writeFileSync(log, '');
  const browserCommands = 5;
  const cap = 2;
  const program = (kind: string): string =>
    [
      "const fs = require('node:fs');",
      `const log = ${JSON.stringify(log)};`,
      'const lines = () => fs.readFileSync(log, "utf8").split("\\n").filter((line) => line !== "");',
      `const count = (word) => lines().filter((line) => line.startsWith('${kind} ' + word)).length;`,
      `fs.appendFileSync(log, '${kind} start\\n');`,
      'let polls = 0; let held = 0; let seen = 0;',
      // Proving that no more start needs a window: 20 polls (about 200 ms) once the cap is reached, in which a pool that
      // broke it would have started another, since its workers start their commands together. Past the cap it ends at once.
      `const wait = () => { const running = count('start') - count('end'); seen = Math.max(seen, running); const ready = count('start') >= Math.min(${cap}, ${browserCommands} - count('end')); if ((ready && (held++ >= 20 || running > ${cap})) || polls++ > 1000) { fs.appendFileSync(log, '${kind} seen ' + seen + '\\n${kind} end\\n'); return; } setTimeout(wait, 10); };`,
      'wait();',
    ].join(' ');
  const commands: TestCommand[] = [
    ...Array.from({ length: browserCommands }, (_, index): TestCommand => ({
      name: `browser ${index}`,
      command: process.execPath,
      argumentsList: ['-e', program('browser')],
      kind: 'browser',
    })),
    { name: 'plain', command: process.execPath, argumentsList: ['-e', program('plain')] },
  ];
  const outcomes = await runTestPool(commands, { jobs: 4, cwd: root, environment: process.env, browserJobs: cap }, () => undefined);
  assert.ok(
    outcomes.every((outcome) => outcome.passed),
    outcomes.map((outcome) => outcome.output).join('\n'),
  );
  const running = fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('browser seen '))
    .map((line) => Number(line.slice('browser seen '.length)));
  assert.equal(running.length, browserCommands);
  assert.equal(Math.max(...running), cap, 'the cap was reached and never passed');
});
