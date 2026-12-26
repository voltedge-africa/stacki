// Goal: one Webstudio holds the lock, a live one is never robbed of it, and a dead one never keeps it.
// Method: the lock functions on a temporary folder, with this process as the living holder and a child that has ended as
// the dead one.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { lockFileIn, releaseLock, type InstanceRecord } from '../../../desktop/bridge/instanceRecord.ts';
import { referenceTo, type ProcessReference } from '../../../desktop/bridge/processes.ts';
import { removeStaleLock, tryTakeLock, updateLock } from '../../../desktop/launcher/instanceLock.mts';

const SELF = referenceTo(process.pid);
const MINE: InstanceRecord = { state: 'starting', launcher: SELF };

function temporaryFolder(): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-lock-'));
  onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function running(server: ProcessReference): InstanceRecord {
  return { state: 'running', server, shell: SELF, origin: 'http://127.0.0.1:4000', handOffToken: 'secret', mark: undefined };
}

function endedProcess(): ProcessReference {
  return { pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: '1' };
}

test('the first launch takes the lock, and the next one is told to wait', () => {
  const folder = temporaryFolder();
  assert.deepEqual(tryTakeLock(folder, MINE), { kind: 'taken' });
  assert.deepEqual(tryTakeLock(folder, MINE), { kind: 'starting' });
  assert.deepEqual(fs.readdirSync(folder), ['instance.json'], 'nothing is left beside it');
});

test('a running instance is found with what is needed to reach it', () => {
  const folder = temporaryFolder();
  tryTakeLock(folder, MINE);
  updateLock(folder, running(SELF));
  assert.deepEqual(tryTakeLock(folder, MINE), { kind: 'running', record: running(SELF) });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(lockFileIn(folder)).mode & 0o777, 0o600, 'it holds a token, so only its owner reads it');
  }
});

test('the lock of a dead process is stale, and so is one whose pid now belongs to another', () => {
  const folder = temporaryFolder();
  const holders: readonly ProcessReference[] = [endedProcess(), ...(process.platform === 'win32' ? [] : [{ pid: process.pid, startedAt: 'long ago' }])];
  for (const holder of holders) {
    fs.writeFileSync(lockFileIn(folder), JSON.stringify(running(holder)));
    const attempt = tryTakeLock(folder, MINE);
    assert.ok(attempt.kind === 'stale', attempt.kind);
    removeStaleLock(folder, attempt.text);
    assert.deepEqual(tryTakeLock(folder, MINE), { kind: 'taken' });
    fs.rmSync(lockFileIn(folder));
  }
});

test('a lock that holds nothing readable, or an address off this computer, is stale', () => {
  const folder = temporaryFolder();
  for (const text of ['', '{', '{"state":"running"}', JSON.stringify({ ...running(SELF), origin: 'http://evil.example' })]) {
    fs.writeFileSync(lockFileIn(folder), text);
    assert.equal(tryTakeLock(folder, MINE).kind, 'stale', text);
  }
});

test('a lock taken again since it was read is put back', () => {
  const folder = temporaryFolder();
  fs.writeFileSync(lockFileIn(folder), JSON.stringify(running(SELF)));
  removeStaleLock(folder, 'what was read before');
  assert.equal(tryTakeLock(folder, MINE).kind, 'running');
  assert.deepEqual(fs.readdirSync(folder), ['instance.json']);
});

test('a server gives back its own lock and not its successor’s', () => {
  const folder = temporaryFolder();
  fs.writeFileSync(lockFileIn(folder), JSON.stringify(running(SELF)));
  releaseLock(folder, process.pid + 1);
  assert.ok(fs.existsSync(lockFileIn(folder)));
  releaseLock(folder, process.pid);
  assert.equal(fs.existsSync(lockFileIn(folder)), false);
  releaseLock(folder, process.pid);
});
