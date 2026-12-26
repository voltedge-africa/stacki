// Goal: the gate counts every suite it selected, and takes silence for a failure.
// Method: the files the gate and the Vitest run hand each other (testRun.ts) are written and read back in a
// throwaway folder, then read again after each is damaged; the per-suite answer is asked for suites that were
// reported, reported failed, and never reported.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { outcomesFor, readOutcomes, readSelection, writeOutcomes, writeSelection } from '#dist/scripts/gate/testRun.js';

function runFolder(context: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-test-run-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('the selection and the outcomes come back as they were written', (context) => {
  const folder = runFolder(context);
  writeSelection(folder, ['test/a.test.ts', 'test/b.test.js']);
  assert.deepEqual(readSelection(folder), ['test/a.test.ts', 'test/b.test.js']);
  const outcomes = [{ name: 'a', passed: true, durationMs: 12 }];
  writeOutcomes(folder, outcomes);
  assert.deepEqual(readOutcomes(folder), outcomes);
});

test('no gate means every suite, and a run that ended early reported nothing', (context) => {
  assert.equal(readSelection(undefined), undefined);
  assert.deepEqual(readOutcomes(runFolder(context)), []);
});

test('a damaged file is refused, never read as an empty run', (context) => {
  const folder = runFolder(context);
  assert.throws(() => readSelection(folder), /ENOENT/);
  fs.writeFileSync(path.join(folder, 'suites.json'), '[1]');
  assert.throws(() => readSelection(folder), /a list of test files/);
  for (const text of ['{}', '[{"name":"a","passed":"yes","durationMs":1}]', '[{"name":"a"}]']) {
    fs.writeFileSync(path.join(folder, 'outcomes.json'), text);
    assert.throws(() => readOutcomes(folder), /how each ended/);
  }
});

test('a suite nobody reported failed, and the answers keep the selected order', () => {
  const reported = [
    { name: 'b', passed: true, durationMs: 5 },
    { name: 'a', passed: false, durationMs: 7 },
  ];
  assert.deepEqual(outcomesFor(['a', 'b', 'silent'], reported), [
    { name: 'a', passed: false, durationMs: 7 },
    { name: 'b', passed: true, durationMs: 5 },
    { name: 'silent', passed: false, durationMs: 0 },
  ]);
});
