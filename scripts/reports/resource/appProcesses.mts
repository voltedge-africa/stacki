// Which processes are the app's, and what each holds: the measuring half of scripts/reports/resourceReport.mts.
//
// Memory is proportional memory (PSS, `/proc/<pid>/smaps_rollup`): a page shared by several processes is divided
// among them, so the sum over an app's processes counts each page once. Summed resident memory would count the
// system webview's libraries once per process and overstate a multi-process app (openspec resource-budget, D1).
//
// What counts as the app's is decided by who started a process, never by its name:
//   - the window's process group (the shell, the webview's own processes, a file dialog);
//   - the server's process group (the server and the helper processes it forks);
//   - every process whose environment carries the server's mark (desktop/bridge/processes.ts): what the server
//     started in a group of its own, such as a terminal's shell, an agent's adapter, a hidden browser;
//   - every descendant of one of those, for a program that cleared its environment;
//   - the guard, which the launcher started for this data folder (desktop/launcher/guard.mts).
// What is left out, and listed with its reason so the sum can be checked:
//   - the site's own programs: whatever carries the variable the server gives a site's dev server, and what that
//     started (electron/lib/nodeTools.ts). The owner's limits exclude them (docs/plans/thin-client.md);
//   - what a person runs in a terminal: the descendants of a terminal's shell. The shell itself is the terminal's.
//
// Linux only: other systems have no `/proc`. Every reader takes the folder to read, so a suite gives it a tree of
// its own making.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** The variable the server sets for a site's own programs (electron/lib/nodeTools.ts SITE_PROGRAM_VARIABLE); a suite holds the two equal. */
export const SITE_PROGRAM_VARIABLE = 'WEBSTUDIO_SITE_PROGRAM';
/** The variable that holds a server's mark (desktop/bridge/processes.ts SERVER_MARK_VARIABLE); a suite holds the two equal. */
export const SERVER_MARK_VARIABLE = 'WEBSTUDIO_SERVER_MARK';

export interface ProcessRow {
  readonly pid: number;
  readonly parentPid: number;
  readonly groupId: number;
  readonly sessionId: number;
  /** The controlling terminal's device number; 0 when the process has none. */
  readonly terminal: number;
  /** The program's short name, as the kernel keeps it. A label only: nothing is decided by it. */
  readonly name: string;
  readonly commandLine: readonly string[];
  /** `NAME=value` entries; undefined when the environment cannot be read (another user's process, or one that has ended). */
  readonly environment: readonly string[] | undefined;
}

/** Who the app is: what the launcher wrote in the lock file, and the data folder of the launch. */
/**
 * The line the server's log gets when it starts an agent's program (shared/properties/ai/agentProgramLine.ts, which a
 * suite holds equal to this): the agent's name and the program's process id.
 */
export const AGENT_PROGRAM_LINE = /^\[ai\] agent program started: agent=([a-z]+) pid=(\d+)$/;

/** The process ids of the agent programs a server's log tells of, in the order they were started. */
export function agentProgramPids(log: string): readonly number[] {
  return log.split('\n').flatMap((line) => {
    const pid = AGENT_PROGRAM_LINE.exec(line.trim())?.[2];
    return pid === undefined ? [] : [Number(pid)];
  });
}

export interface AppIdentity {
  /** The agent programs the server said it started: they and what they start are named and left out. Absent: none. */
  readonly agentProgramPids?: readonly number[];
  readonly serverPid: number;
  readonly shellPid: number;
  readonly mark: string | undefined;
  readonly dataFolder: string;
}

export type ProcessRole = 'shell' | 'webview' | 'server' | 'guard' | 'terminal' | 'helper';

export type ProcessVerdict =
  | { readonly kind: 'counted'; readonly role: ProcessRole }
  | { readonly kind: 'excluded'; readonly reason: 'site-program' | 'terminal-program' | 'agent-program' };

export interface AppProcess {
  readonly row: ProcessRow;
  readonly verdict: ProcessVerdict;
}

/** An app's process with what it holds: proportional memory in kilobytes, 0 for one with none to report (a zombie, one that just ended). */
export interface MeasuredProcess extends AppProcess {
  readonly pssKilobytes: number;
  /** The command line, for a reader who asks what a helper is. Empty for a process that has ended. */
  readonly command: string;
}

export interface MemorySample {
  /** The sum over counted processes, in kilobytes. */
  readonly countedKilobytes: number;
  /** The sum over what was left out, for the record. */
  readonly excludedKilobytes: number;
  readonly processes: readonly MeasuredProcess[];
}

/** Every process under `procRoot` that can be read. One that ends between the listing and a read is left out. */
export function readProcessTable(procRoot = '/proc'): readonly ProcessRow[] {
  let names: readonly string[];
  try {
    names = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  const rows: ProcessRow[] = [];
  // Bounded by the listing: one entry per process there was.
  for (const name of names) {
    if (!/^\d+$/.test(name)) {
      continue;
    }
    const row = readProcess(procRoot, Number(name));
    if (row !== undefined) {
      rows.push(row);
    }
  }
  return rows;
}

function readProcess(procRoot: string, pid: number): ProcessRow | undefined {
  const folder = path.join(procRoot, String(pid));
  const stat = readText(path.join(folder, 'stat'));
  if (stat === undefined) {
    return undefined;
  }
  const parsed = parseStat(stat);
  if (parsed === undefined) {
    return undefined;
  }
  const commandLine = readText(path.join(folder, 'cmdline'));
  const environment = readText(path.join(folder, 'environ'));
  return {
    pid,
    ...parsed,
    commandLine: commandLine === undefined ? [] : splitZeroEnded(commandLine),
    environment: environment === undefined ? undefined : splitZeroEnded(environment),
  };
}

/**
 * The fields of `/proc/<pid>/stat` this module uses. The program's name comes second, in parentheses, and may itself
 * hold spaces and parentheses, so the rest is read after the last closing one.
 */
export function parseStat(stat: string): Pick<ProcessRow, 'parentPid' | 'groupId' | 'sessionId' | 'terminal' | 'name'> | undefined {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) {
    return undefined;
  }
  // After the name: state, parent, group, session, terminal, and fields this module has no use for.
  const fields = stat.slice(close + 2).split(' ');
  const [parentPid, groupId, sessionId, terminal] = [fields[1], fields[2], fields[3], fields[4]].map(Number);
  if (parentPid === undefined || groupId === undefined || sessionId === undefined || terminal === undefined) {
    return undefined;
  }
  if (![parentPid, groupId, sessionId, terminal].every(Number.isSafeInteger)) {
    return undefined;
  }
  return { parentPid, groupId, sessionId, terminal, name: stat.slice(open + 1, close) };
}

/** The `Pss:` line of a `smaps_rollup`, in kilobytes; undefined when there is none. */
export function parsePss(rollup: string): number | undefined {
  const found = /^Pss:\s+(\d+) kB$/m.exec(rollup)?.[1];
  return found === undefined ? undefined : Number(found);
}

function splitZeroEnded(text: string): readonly string[] {
  return text.split('\0').filter((entry) => entry !== '');
}

function readText(file: string): string | undefined {
  try {
    // Bytes kept as they are: a command line is whatever bytes its program was given.
    return fs.readFileSync(file, 'latin1');
  } catch {
    return undefined;
  }
}

/** The app's processes among `table`, each with why it counts or why it does not. */
export function appProcesses(table: readonly ProcessRow[], app: AppIdentity): readonly AppProcess[] {
  const byPid = new Map(table.map((row) => [row.pid, row]));
  const childrenOf = new Map<number, ProcessRow[]>();
  for (const row of table) {
    const siblings = childrenOf.get(row.parentPid);
    if (siblings === undefined) {
      childrenOf.set(row.parentPid, [row]);
    } else {
      siblings.push(row);
    }
  }
  const markEntry = app.mark === undefined ? undefined : `${SERVER_MARK_VARIABLE}=${app.mark}`;
  const ours = new Set<number>();
  for (const row of table) {
    const marked = markEntry !== undefined && row.environment?.includes(markEntry) === true;
    if (row.groupId === app.shellPid || row.groupId === app.serverPid || marked || isGuard(row, app)) {
      ours.add(row.pid);
    }
  }
  // Each process is added once, so the queue ends: a process has one parent and the table is finite.
  for (const queue = [...ours]; queue.length > 0;) {
    const parent = queue.pop();
    for (const child of parent === undefined ? [] : (childrenOf.get(parent) ?? [])) {
      if (!ours.has(child.pid)) {
        ours.add(child.pid);
        queue.push(child.pid);
      }
    }
  }
  const found: AppProcess[] = [];
  for (const pid of ours) {
    const row = byPid.get(pid);
    if (row !== undefined) {
      found.push({ row, verdict: verdictOf(row, app, byPid) });
    }
  }
  return found.sort((first, second) => first.row.pid - second.row.pid);
}

function verdictOf(row: ProcessRow, app: AppIdentity, byPid: ReadonlyMap<number, ProcessRow>): ProcessVerdict {
  if (row.pid === app.shellPid) {
    return { kind: 'counted', role: 'shell' };
  }
  if (row.pid === app.serverPid) {
    return { kind: 'counted', role: 'server' };
  }
  if (isGuard(row, app)) {
    return { kind: 'counted', role: 'guard' };
  }
  // Walks towards the server: each step is a process's one parent, and the walk stops at a pid seen before.
  const seen = new Set<number>();
  for (let current: ProcessRow | undefined = row; current !== undefined && !seen.has(current.pid); current = byPid.get(current.parentPid)) {
    seen.add(current.pid);
    if (app.agentProgramPids?.includes(current.pid) === true) {
      return { kind: 'excluded', reason: 'agent-program' };
    }
    if (isSiteProgram(current)) {
      return { kind: 'excluded', reason: 'site-program' };
    }
    if (current.pid !== row.pid && isTerminalShell(current, app)) {
      return { kind: 'excluded', reason: 'terminal-program' };
    }
    if (current.pid === app.serverPid || current.pid === app.shellPid) {
      break;
    }
  }
  if (isTerminalShell(row, app)) {
    return { kind: 'counted', role: 'terminal' };
  }
  return { kind: 'counted', role: row.groupId === app.shellPid ? 'webview' : 'helper' };
}

function isSiteProgram(row: ProcessRow): boolean {
  return row.environment?.some((entry) => entry.startsWith(`${SITE_PROGRAM_VARIABLE}=`)) === true;
}

/** A terminal's shell: the leader of a session of its own that has a terminal, started by the server. */
function isTerminalShell(row: ProcessRow, app: AppIdentity): boolean {
  return row.parentPid === app.serverPid && row.sessionId === row.pid && row.terminal !== 0;
}

/** The guard is the one process the launcher leaves that neither group holds: it waits to start the launcher for this data folder. */
function isGuard(row: ProcessRow, app: AppIdentity): boolean {
  return row.commandLine.includes('--after-server') && row.commandLine.includes(`--data-folder=${app.dataFolder}`);
}

/**
 * The app's processes with their memory read. Only theirs: the kernel walks a process's whole address space to answer
 * `smaps_rollup`, which is too slow to ask of every process on the computer twice a second.
 */
export function withMemory(processes: readonly AppProcess[], procRoot = '/proc'): readonly MeasuredProcess[] {
  return processes.map((process) => {
    const rollup = readText(path.join(procRoot, String(process.row.pid), 'smaps_rollup'));
    const command = splitZeroEnded(readText(path.join(procRoot, String(process.row.pid), 'cmdline')) ?? '').join(' ');
    return { ...process, pssKilobytes: rollup === undefined ? 0 : (parsePss(rollup) ?? 0), command };
  });
}

/** The sums of one moment. */
export function sampleMemory(processes: readonly MeasuredProcess[]): MemorySample {
  let countedKilobytes = 0;
  let excludedKilobytes = 0;
  for (const { verdict, pssKilobytes } of processes) {
    if (verdict.kind === 'counted') {
      countedKilobytes += pssKilobytes;
    } else {
      excludedKilobytes += pssKilobytes;
    }
  }
  return { countedKilobytes, excludedKilobytes, processes };
}

/** What the app holds now. */
export function measureApp(app: AppIdentity, procRoot = '/proc'): MemorySample {
  return sampleMemory(withMemory(appProcesses(readProcessTable(procRoot), app), procRoot));
}
