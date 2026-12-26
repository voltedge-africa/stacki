// What the guard starts once the server's process has ended (guard.mts).
//
// A server that stopped in order has closed the window and removed the lock file, so a lock that still names an ended
// server means it died. Its window can do nothing by then, not even close: closing asks the server. So the window is
// ended here, with whatever else the server left running, and the person is told.

import * as fs from 'node:fs';
import { lockFileIn, parseInstanceRecord, type InstanceRecord } from '../bridge/instanceRecord.ts';
import { isRunning, stopMarkedProcesses, stopProcessGroup } from '../bridge/processes.ts';
import { removeStaleLock } from './instanceLock.mts';
import { showMessage } from './message.mts';
import { serverLogFile } from './serverProcess.mts';

export async function cleanUpAfterServer(dataFolder: string): Promise<'nothing' | 'crashed'> {
  let text: string;
  try {
    text = fs.readFileSync(lockFileIn(dataFolder), 'utf8');
  } catch {
    return 'nothing';
  }
  const record = parseInstanceRecord(text);
  // A launcher that is still starting looks after its own server, and a running one is a later launch's.
  if (record?.state !== 'running' || isRunning(record.server)) {
    return 'nothing';
  }
  await clearCrashedInstance(record);
  removeStaleLock(dataFolder, text);
  await showMessage(`Webstudio stopped unexpectedly, so its window was closed. Start Webstudio again to continue.\n\nDetails: ${serverLogFile(dataFolder)}`);
  return 'crashed';
}

/** Ends what an instance that crashed left behind: its window, and programs its server had started. */
export async function clearCrashedInstance(record: InstanceRecord | undefined): Promise<void> {
  if (record?.state === 'running') {
    await Promise.all([stopProcessGroup(record.shell), stopProcessGroup(record.server)]);
    // What the server had started in groups of their own: a development server, an install, a terminal's shell.
    if (record.mark !== undefined) {
      await stopMarkedProcesses(record.mark);
    }
  }
}
