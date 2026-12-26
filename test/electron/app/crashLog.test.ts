// Goal: what went wrong is kept in a bounded log a person can read: the newest entries stay, each is cut to its field
// bounds with the home folder written as a tilde, a damaged file or entry loses only itself, and a place that cannot be
// written does not throw. The log is the app's whatever runs it: the window's failures under Electron, the process's own.
// Method: the crash log (electron/app/crashLog.ts) from dist/, driven past its ring, with damaged files and entries, and
// through a real temporary directory.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import {
  CRASH_LOG_FILE,
  CRASH_LOG_LIMITS,
  appendCrash,
  describeCrashLog,
  parseCrashLog,
  readCrashLog,
  serializeCrashLog,
  writeCrashLog,
} from '#dist/electron/app/crashLog.js';
import type { CrashRecord } from '#dist/electron/app/crashLog.js';

function record(index: number, overrides: { readonly detail?: string; readonly reason?: string } = {}): CrashRecord {
  return { atMs: 1_700_000_000_000 + index, source: 'renderer-gone', reason: overrides.reason ?? `reason ${index}`, detail: overrides.detail ?? '' };
}

test('the crash log is a ring: the newest entries stay, the oldest go', () => {
  let log: readonly CrashRecord[] = [];
  for (let index = 0; index < CRASH_LOG_LIMITS.entriesMax + 20; index++) {
    log = appendCrash(log, record(index), undefined);
  }
  assert.equal(log.length, CRASH_LOG_LIMITS.entriesMax);
  assert.equal(log.at(-1)?.reason, `reason ${CRASH_LOG_LIMITS.entriesMax + 19}`);
  assert.equal(log[0]?.reason, 'reason 20');
});

test('one record is cut to its field bounds and writes the home directory as a tilde', () => {
  const log = appendCrash(
    [],
    record(0, {
      reason: `/Users/someone/site failed ${'x'.repeat(CRASH_LOG_LIMITS.reasonCharsMax)}`,
      detail: `at /Users/someone/a.ts ${'y'.repeat(CRASH_LOG_LIMITS.detailCharsMax * 2)}`,
    }),
    '/Users/someone',
  );
  assert.equal(log[0]?.reason.length, CRASH_LOG_LIMITS.reasonCharsMax);
  assert.ok(log[0]?.reason.startsWith('~/site failed'));
  assert.equal(log[0]?.detail.length, CRASH_LOG_LIMITS.detailCharsMax);
  assert.ok(log[0]?.detail.startsWith('at ~/a.ts'));
});

test('the log round-trips through text, and a damaged file or entry loses only itself', () => {
  const log = [record(1), record(2, { detail: 'frame' })];
  assert.deepEqual(parseCrashLog(serializeCrashLog(log)), log);
  assert.deepEqual(parseCrashLog(''), []);
  assert.deepEqual(parseCrashLog('not json'), []);
  assert.deepEqual(parseCrashLog('{"a":1}'), []);
  const mixed = JSON.stringify([
    record(1),
    { atMs: 'x', source: 'renderer-gone', reason: 'r', detail: '' },
    { ...record(2), source: 'invented' },
    5,
    undefined,
    record(3),
  ]);
  assert.deepEqual(
    parseCrashLog(mixed).map((entry) => entry.reason),
    ['reason 1', 'reason 3'],
  );
  assert.deepEqual(parseCrashLog('['.repeat(CRASH_LOG_LIMITS.fileBytesMax + 1)), []);
});

test('describing the log lists the newest first', () => {
  const text = describeCrashLog([record(1), record(2, { detail: 'the frames' })]);
  assert.ok(text.indexOf('reason 2') < text.indexOf('reason 1'));
  assert.match(text, /the frames/);
});

test('the log is written to and read from a directory, and an unwritable place does not throw', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-crash-log-'));
  try {
    assert.deepEqual(readCrashLog(directory), []);
    assert.equal(writeCrashLog(directory, [record(1)]), true);
    assert.deepEqual(readCrashLog(directory), [record(1)]);
    fs.writeFileSync(path.join(directory, CRASH_LOG_FILE), 'damaged');
    assert.deepEqual(readCrashLog(directory), []);
    const blocker = path.join(directory, 'file');
    fs.writeFileSync(blocker, '');
    assert.equal(writeCrashLog(path.join(blocker, 'inside'), [record(1)]), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
