// Taking the lock file (`desktop/bridge/instanceRecord.ts` says what is in it).
//
// The file is made whole or not at all: it is written under another name and then linked to its own, and linking fails
// when the name is taken. So of two launches at the same moment one wins and the other reads a complete record.
//
// A lock is stale when the process it names has ended. A stale lock is moved aside before it is replaced, and what was
// moved is compared with what was read: a third launch may have replaced it in between, and its lock is put back.

import * as fs from 'node:fs';
import { lockFileIn, parseInstanceRecord, type InstanceRecord } from '../bridge/instanceRecord.ts';
import { isRunning } from '../bridge/processes.ts';

export type LockAttempt =
  | { readonly kind: 'taken' }
  /** Another launch is starting the server: ask again shortly. */
  | { readonly kind: 'starting' }
  | { readonly kind: 'running'; readonly record: Extract<InstanceRecord, { state: 'running' }> }
  /** The process it names has ended, or it holds nothing readable. */
  | { readonly kind: 'stale'; readonly text: string; readonly record: InstanceRecord | undefined };

export function tryTakeLock(dataFolder: string, record: InstanceRecord): LockAttempt {
  const file = lockFileIn(dataFolder);
  const draft = writeDraft(file, record);
  try {
    fs.linkSync(draft, file);
    return { kind: 'taken' };
  } catch (error: unknown) {
    if (!isFileExists(error)) {
      throw error;
    }
  } finally {
    fs.rmSync(draft, { force: true });
  }
  return readLock(file);
}

/** Replaces the lock this launch holds with what is true now. */
export function updateLock(dataFolder: string, record: InstanceRecord): void {
  const file = lockFileIn(dataFolder);
  fs.renameSync(writeDraft(file, record), file);
}

export function removeStaleLock(dataFolder: string, staleText: string): void {
  const file = lockFileIn(dataFolder);
  const aside = `${file}.stale-${process.pid}`;
  try {
    fs.renameSync(file, aside);
    if (fs.readFileSync(aside, 'utf8') !== staleText) {
      fs.linkSync(aside, file);
    }
  } catch {
    // Somebody else removed it, or took the lock again after we moved theirs: the next attempt reads what is there.
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

function readLock(file: string): LockAttempt {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { kind: 'starting' }; // Removed since: the next attempt can take it.
  }
  const record = parseInstanceRecord(text);
  if (record?.state === 'starting' && isRunning(record.launcher)) {
    return { kind: 'starting' };
  }
  if (record?.state === 'running' && isRunning(record.server)) {
    return { kind: 'running', record };
  }
  return { kind: 'stale', text, record };
}

function writeDraft(file: string, record: InstanceRecord): string {
  const draft = `${file}.${process.pid}`;
  // For its owner's eyes: the token in it opens the server.
  fs.writeFileSync(draft, JSON.stringify(record), { mode: 0o600 });
  return draft;
}

function isFileExists(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, 'code') === 'EEXIST';
}
