// Goal: a Vitest run says what the gate needs: each suite's line in the gate's own log format, a failure's
// evidence under it, a program suite run as a program, and a worker past its memory bound named for killing.
// Method: each part (gateReporter, testConfig, programSuite, testMemory) is called with good and bad input; the
// program is a real process. The whole is proven by every gate run, whose log these lines are.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { failureLines, suiteName } from '../../../scripts/gate/gateReporter.mts';
import { isProgramSuite } from '../../../scripts/gate/testConfig.mts';
import { runProgramSuite } from '../../../scripts/gate/programSuite.mts';
import { workersPastBound } from '../../../scripts/gate/testMemory.mts';

test('a suite is named by its path under test/, without its ending', () => {
  assert.equal(suiteName(path.resolve('test/renderer/style/focus.test.ts')), 'renderer/style/focus');
  assert.equal(suiteName(path.resolve('test/scripts/gate/testRun.test.ts')), 'scripts/gate/testRun');
});

test('a failure reads as the log digest expects it, and a program keeps its own report', () => {
  const lines = failureLines(2, 'the menu opens', { name: 'Error', message: 'closed\nstill', stack: '' });
  assert.equal(lines, 'not ok 2 - the menu opens\n  error: |-\n    closed\n    still');
  assert.equal(failureLines(1, 'any', { name: 'ProgramFailed', message: 'menu: 1 of 4 failed', stack: '' }), 'menu: 1 of 4 failed');
});

test('a suite without Vitest is a program', () => {
  assert.equal(isProgramSuite("import { test } from 'vite-plus/test';\n"), false);
  assert.equal(isProgramSuite("const assert = require('node:assert');\n"), true);
  assert.equal(isProgramSuite("// import { test } from 'vite-plus/test';\n"), true, 'a mention in a comment is no import');
});

test('a program suite passes and fails by its exit code, and a failure carries its own output', async (context) => {
  const folder = path.join('node_modules', '.webstudio-test', 'program-suite');
  fs.mkdirSync(folder, { recursive: true });
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const program = (name: string, source: string): string => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, source);
    return file;
  };
  await runProgramSuite(program('passes.cjs', "console.log('menu: 4 passed');"));
  await assert.rejects(runProgramSuite(program('fails.cjs', "console.log('menu: 1 of 4 failed'); process.exitCode = 1;")), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'ProgramFailed');
    assert.match(error.message, /menu: 1 of 4 failed/);
    return true;
  });
});

test('only this run’s own workers past the bound are named, from what ps prints', () => {
  const printed = ['  10     1   9000', '  11   100   2048', '  12   100   1024', '  13   200   9000', '', 'garbage'].join('\n');
  assert.deepEqual(workersPastBound(printed, 100, 1024 * 1024), [{ processId: 11, rssBytes: 2048 * 1024 }]);
});
