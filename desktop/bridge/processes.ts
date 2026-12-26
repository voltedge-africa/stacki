// The two processes the launcher leaves behind (the server and the shell), named so that they can be checked and
// stopped later by somebody who is not their parent.
//
// Why a pid is not enough: the system gives a dead process's pid to a new one. Stopping "pid 4242" a day after a crash
// could stop the person's editor. A reference therefore also holds when the process started, and a process that started
// at another moment is another process.
//
// Both are started as the leader of their own process group (`detached`), so stopping one stops whatever it started
// in that group: the webview's helpers, a file dialog, the server's helper processes.
//
// The server also starts programs in groups of their own (a project's development server, an install, a terminal's
// shell), because that is how it stops one of them with everything under it. After an orderly stop none is left. After
// a crash they are nobody's children and in nobody's group, so they are found by a mark instead: the launcher gives
// each server it starts a random word in its environment, which everything the server starts inherits.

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

/** The variable that holds a server's mark, in its environment and in that of everything it starts. */
export const SERVER_MARK_VARIABLE = 'WEBSTUDIO_SERVER_MARK';
/** What a mark looks like: only such a word is ever searched for, so nothing a lock file holds can widen the search. */
const MARK_PATTERN = /^[0-9a-f]{32}$/;

export function isServerMark(input: unknown): input is string {
  return typeof input === 'string' && MARK_PATTERN.test(input);
}

/**
 * Ends every process that carries `mark`: asked first, killed after a grace. For what a server that crashed left
 * running; a server that stopped in order has ended its programs itself. Settles when none is left, or the wait is over.
 */
export async function stopMarkedProcesses(mark: string): Promise<void> {
  if (!isServerMark(mark)) {
    return;
  }
  const asked = markedProcesses(mark);
  for (const pid of asked) {
    signal(pid, 'SIGTERM');
  }
  const deadlineMs = performance.now() + PROCESS_LIMITS.graceMs;
  // Ends when none is left or the grace is over.
  while (asked.length > 0 && markedProcesses(mark).length > 0 && performance.now() < deadlineMs) {
    await pause(PROCESS_LIMITS.pollMs);
  }
  for (const pid of markedProcesses(mark)) {
    signal(pid, 'SIGKILL');
  }
}

/** The processes of this user whose environment holds the mark, this one left out. Empty where the system does not say. */
function markedProcesses(mark: string): readonly number[] {
  const entry = `${SERVER_MARK_VARIABLE}=${mark}`;
  switch (OPERATING_SYSTEM) {
    case 'linux':
      return fs.readdirSync('/proc').flatMap((name) => {
        const pid = /^\d+$/.test(name) ? Number(name) : undefined;
        if (pid === undefined || pid === process.pid) {
          return [];
        }
        try {
          // One variable after another, each ended by a zero byte. Another user's process cannot be read, and is not ours.
          return fs.readFileSync(`/proc/${name}/environ`, 'latin1').split('\0').includes(entry) ? [pid] : [];
        } catch {
          return [];
        }
      });
    case 'macos': {
      // `-E` adds the environment to the command, for this user's own processes.
      const rows = spawnSync('ps', ['-A', '-E', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n');
      return rows.flatMap((row) => {
        const pid = Number(row.trim().split(/\s+/)[0]);
        return row.split(/\s+/).includes(entry) && Number.isSafeInteger(pid) && pid !== process.pid ? [pid] : [];
      });
    }
    case 'windows':
      return []; // The tree is ended by `taskkill /T` while its root still lives; a root that died leaves no list to read.
  }
}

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

/** Whether nothing of the process and its group runs any more, waited for up to `durationMsMax`. */
export async function groupEndsWithin(reference: ProcessReference, durationMsMax: number): Promise<boolean> {
  const deadlineMs = performance.now() + durationMsMax;
  while (performance.now() < deadlineMs) {
    if (!groupRuns(reference.pid)) {
      return true;
    }
    await pause(PROCESS_LIMITS.pollMs);
  }
  return !groupRuns(reference.pid);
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
  if (!(await groupEndsWithin(reference, PROCESS_LIMITS.graceMs))) {
    signal(group, 'SIGKILL');
    await groupEndsWithin(reference, PROCESS_LIMITS.killWaitMs);
  }
}

/**
 * Whether anything in the group still runs. The kernel answers signals for a zombie too, a program that has ended and that
 * its parent has yet to collect. The window's parent is the launcher, which is gone, so that is left to whatever adopts
 * orphans, in its own time: waiting for it used up every limit here, nine seconds of a held lock after the window closed.
 */
function groupRuns(leaderPid: number): boolean {
  if (OPERATING_SYSTEM === 'windows') {
    return answersSignal(leaderPid); // Windows has no groups and no zombies.
  }
  // Nearly always the answer, and it costs nothing. Only a group that is still there is looked into.
  return answersSignal(-leaderPid) && groupStates(leaderPid).some((state) => !state.startsWith('Z'));
}

/** The state letter of every process in the group. */
function groupStates(group: number): readonly string[] {
  if (OPERATING_SYSTEM !== 'linux') {
    const rows = spawnSync('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' }).stdout.split('\n');
    return rows.map((row) => row.trim().split(/\s+/)).flatMap(([id, state]) => (Number(id) === group && state !== undefined ? [state] : []));
  }
  return fs.readdirSync('/proc').flatMap((name) => {
    const fields = /^\d+$/.test(name) ? statFields(Number(name)) : undefined;
    return fields !== undefined && Number(fields[2]) === group ? [String(fields[0])] : [];
  });
}

/** What Linux says of a process from its state on: state, parent, group, …; undefined when there is none. */
function statFields(pid: number): readonly string[] | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The program's name comes before, in parentheses, and may itself hold spaces and parentheses.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  } catch {
    return undefined;
  }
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
      const fields = statFields(pid);
      return fields?.[0] === 'Z' ? undefined : fields?.[19];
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
