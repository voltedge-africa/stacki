// The two processes the launcher leaves behind (the server and the shell), named so that they can be checked and
// stopped later by somebody who is not their parent.
//
// Why a pid is not enough: the system gives a dead process's pid to a new one. Stopping "pid 4242" a day after a crash
// could stop the person's editor. A reference therefore also holds when the process started, and a process that started
// at another moment is another process.
//
// Both are started as the leader of their own process group (`detached`), so stopping one stops whatever it started:
// the webview's helpers, a file dialog, a development server.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { OPERATING_SYSTEM } from './operatingSystem.ts';
import { isRecord } from './shellResult.ts';

export interface ProcessReference {
  readonly pid: number;
  /** When it started, in whatever words the system uses; undefined where the system does not say (Windows). */
  readonly startedAt: string | undefined;
}

const PROCESS_LIMITS = {
  /** How long a process group gets to end after it was asked, before it is killed. */
  graceMs: 3_000,
  killWaitMs: 1_000,
  pollMs: 20,
} as const;

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

export function referenceTo(pid: number): ProcessReference {
  return { pid, startedAt: startOf(pid) };
}

export function parseProcessReference(input: unknown): ProcessReference | undefined {
  if (!isRecord(input) || !Number.isSafeInteger(input['pid'])) {
    return undefined;
  }
  const pid = Number(input['pid']);
  const startedAt = input['startedAt'];
  // Signals to pid 0 and to negative pids reach whole groups, ours among them.
  return pid > 1 ? { pid, startedAt: typeof startedAt === 'string' ? startedAt : undefined } : undefined;
}

export function isRunning(reference: ProcessReference): boolean {
  if (!answersSignal(reference.pid)) {
    return false;
  }
  if (OPERATING_SYSTEM === 'windows') {
    return true;
  }
  const startedAt = startOf(reference.pid);
  return startedAt !== undefined && startedAt === reference.startedAt;
}

/** Asks this one process to end, and leaves its group alone: a webview's helpers end by themselves, once they have saved. */
export function askToEnd(reference: ProcessReference): void {
  if (isRunning(reference)) {
    signal(reference.pid, 'SIGTERM');
  }
}

/** Whether nothing of the process and its group is left, waited for up to `durationMsMax`. */
export async function groupEndsWithin(reference: ProcessReference, durationMsMax: number): Promise<boolean> {
  // Windows has no groups; there the process itself is what can be asked about.
  return await hasEnded(OPERATING_SYSTEM === 'windows' ? reference.pid : -reference.pid, durationMsMax);
}

/** Ends the process and everything in its group: asked first, killed after a grace. Settles when none of it is left. */
export async function stopProcessGroup(reference: ProcessReference): Promise<void> {
  if (OPERATING_SYSTEM === 'windows') {
    if (isRunning(reference)) {
      spawnSync('taskkill.exe', ['/PID', String(reference.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    }
    return;
  }
  // A dead leader's group may still have members, and no new process gets its number while it has. A living process
  // under that number which is not ours means the group ended and the number was given away.
  if (answersSignal(reference.pid) && startOf(reference.pid) !== undefined && !isRunning(reference)) {
    return;
  }
  const group = -reference.pid;
  if (!signal(group, 'SIGTERM')) {
    return;
  }
  if (!(await hasEnded(group, PROCESS_LIMITS.graceMs))) {
    signal(group, 'SIGKILL');
    await hasEnded(group, PROCESS_LIMITS.killWaitMs);
  }
}

async function hasEnded(group: number, durationMs: number): Promise<boolean> {
  const deadlineMs = performance.now() + durationMs;
  while (performance.now() < deadlineMs) {
    if (!answersSignal(group)) {
      return true;
    }
    await pause(PROCESS_LIMITS.pollMs);
  }
  return !answersSignal(group);
}

function signal(target: number, name: NodeJS.Signals): boolean {
  try {
    return process.kill(target, name);
  } catch {
    return false; // It has ended, which is what was wanted.
  }
}

function answersSignal(target: number): boolean {
  try {
    return process.kill(target, 0);
  } catch {
    return false;
  }
}

/** When the process started, or undefined when it has ended (a zombie has) or the system does not say. */
function startOf(pid: number): string | undefined {
  switch (OPERATING_SYSTEM) {
    case 'linux': {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        // The program's name comes second, in parentheses, and may itself hold spaces and parentheses.
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return fields[0] === 'Z' ? undefined : fields[19];
      } catch {
        return undefined;
      }
    }
    case 'windows':
      return undefined;
    case 'macos': {
      const line = spawnSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout.trim();
      const [state, ...started] = line.split(/\s+/);
      return state === undefined || state.length === 0 || state.startsWith('Z') ? undefined : started.join(' ');
    }
  }
}
