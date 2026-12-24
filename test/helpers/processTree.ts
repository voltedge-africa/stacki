// Asking the system what is left of a process tree a test started.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { waitFor } from './waitFor.mts';

// Whether the process still runs. On macOS and Linux an ended process stays a zombie until its parent collects its
// exit status, and signal 0 still reaches a zombie. An orphaned grandchild is collected by the system's init process,
// later under load: the full gate saw it as alive although it had ended and closed every file. A zombie holds no
// folder and writes nothing, so it counts as ended. Windows has no zombies.
export function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
  } catch (error: unknown) {
    assert.ok(error instanceof Error);
    assert.equal(Reflect.get(error, 'code'), 'ESRCH', String(error));
    return false;
  }
  if (process.platform === 'win32') {
    return true;
  }
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(processId)], { encoding: 'utf8' });
  assert.equal(state.error, undefined, String(state.error));
  const status = state.stdout.trim();
  if (status.length === 0) {
    return false; // Collected between the signal and `ps`.
  }
  return !status.startsWith('Z');
}

/** The two process ids a test's script wrote to `idsFile` once both were running. */
export async function startedTree(idsFile: string): Promise<readonly number[]> {
  const text = await waitFor({
    what: 'the command and its grandchild to start',
    read: () => (fs.existsSync(idsFile) ? fs.readFileSync(idsFile, 'utf8') : ''),
    until: (value) => value.endsWith(']'),
  });
  const ids: unknown = JSON.parse(text);
  assert.ok(Array.isArray(ids));
  const processIds = ids.filter((id): id is number => Number.isSafeInteger(id));
  assert.equal(processIds.length, 2, text);
  return processIds;
}
