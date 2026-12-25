// The lock file: one Stacki per user data folder, and how a second launch reaches the first.
//
// It is `instance.json` in the user data folder, readable by its owner only because it holds a token. The launcher
// makes it (`desktop/launcher/instanceLock.mts` holds the rules for taking it) and the server removes it when it stops
// in order. A lock file whose server has ended is therefore the mark of a crash.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isLoopbackUrl } from './launchProtocol.ts';
import { isServerMark, parseProcessReference, type ProcessReference } from './processes.ts';
import { isRecord, parseJson } from './shellResult.ts';

export type InstanceRecord =
  /** A launcher is starting the server; the next launch waits for it. */
  | { readonly state: 'starting'; readonly launcher: ProcessReference }
  | {
      readonly state: 'running';
      readonly server: ProcessReference;
      readonly shell: ProcessReference;
      /** `http://127.0.0.1:<port>`, with no token in it. */
      readonly origin: string;
      readonly handOffToken: string;
      /** The word in the server's environment that everything it starts inherits (processes.ts); undefined in a lock an older version wrote. */
      readonly mark: string | undefined;
    };

const LOCK_FILE = 'instance.json';

export function lockFileIn(dataFolder: string): string {
  return path.join(dataFolder, LOCK_FILE);
}

export function parseInstanceRecord(text: string): InstanceRecord | undefined {
  const input = parseJson(text);
  if (!isRecord(input)) {
    return undefined;
  }
  if (input['state'] === 'starting') {
    const launcher = parseProcessReference(input['launcher']);
    return launcher === undefined ? undefined : { state: 'starting', launcher };
  }
  const server = parseProcessReference(input['server']);
  const shell = parseProcessReference(input['shell']);
  const { origin, handOffToken } = input;
  if (input['state'] !== 'running' || server === undefined || shell === undefined || typeof origin !== 'string' || typeof handOffToken !== 'string') {
    return undefined;
  }
  return isLoopbackUrl(origin)
    ? { state: 'running', server, shell, origin, handOffToken, mark: isServerMark(input['mark']) ? input['mark'] : undefined }
    : undefined;
}

/** Removes the lock file if it still names this server, so a server that stops late cannot remove its successor's. */
export function releaseLock(dataFolder: string, serverPid: number): void {
  const file = lockFileIn(dataFolder);
  try {
    const record = parseInstanceRecord(fs.readFileSync(file, 'utf8'));
    if (record?.state === 'running' && record.server.pid === serverPid) {
      fs.rmSync(file, { force: true });
    }
  } catch {
    // No lock file: there is nothing to release.
  }
}
