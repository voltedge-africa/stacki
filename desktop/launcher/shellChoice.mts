// Which of the Linux package's two shell programs a launch starts: Webstudio's own (desktop/README.md, "Our own Linux
// shell") where the system can load it, and otherwise the released Neutralino, so that nobody loses the app to ours.
//
// What ours needs is written beside it by packaging. The check reads that file, looks for one library and asks this
// runtime for its C library's version: no process is started. A wrong "no" costs only what ours adds.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isRecord, parseJson } from '../bridge/shellResult.ts';

/** Beside the released program, in the app folder's `shell/`. */
export const OWN_SHELL_MANIFEST = 'own-shell.json';

export interface OwnShell {
  /** Relative to the folder that holds the manifest. */
  readonly program: string;
  /** The oldest C library the program runs on. */
  readonly glibc: string;
  /** The library it has to find, by its file's name. */
  readonly library: string;
  readonly sha256: string;
}

export interface ShellFacts {
  /** What the package says of its own shell; undefined where it has none. */
  readonly own: OwnShell | undefined;
  /** This system's C library; undefined where it is not glibc. */
  readonly systemGlibc: string | undefined;
  readonly library: 'present' | 'absent';
}

interface ShellChoice {
  readonly program: string;
  /** One line for the log: which, and why. */
  readonly line: string;
}

export function chooseShell(released: string, facts: ShellFacts): ShellChoice {
  const { own, systemGlibc, library } = facts;
  const releasedBecause = (why: string): ShellChoice => ({ program: released, line: `shell: the released Neutralino, because ${why}` });
  if (own === undefined) {
    return releasedBecause('this package has no other');
  }
  if (systemGlibc === undefined) {
    return releasedBecause(`Webstudio's own needs glibc ${own.glibc} and this system names none`);
  }
  if (systemGlibc.localeCompare(own.glibc, 'en', { numeric: true }) < 0) {
    return releasedBecause(`Webstudio's own needs glibc ${own.glibc} and this system has ${systemGlibc}`);
  }
  if (library === 'absent') {
    return releasedBecause(`Webstudio's own needs ${own.library}, which this system does not have`);
  }
  return { program: path.join(path.dirname(released), own.program), line: `shell: Webstudio's own (glibc ${systemGlibc}, ${own.library} found)` };
}

function parseOwnShell(input: unknown): OwnShell | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  const { program, glibc, library, sha256 } = input;
  if (typeof program !== 'string' || typeof glibc !== 'string' || typeof library !== 'string' || typeof sha256 !== 'string') {
    return undefined;
  }
  return { program, glibc, library, sha256 };
}

/** Where 64-bit x86 distributions keep their libraries (Debian and Ubuntu, Fedora, Arch), after what the person added. */
const LIBRARY_FOLDERS = ['/usr/lib/x86_64-linux-gnu', '/usr/lib64', '/usr/lib', '/usr/local/lib'] as const;

export function readShellFacts(released: string, environment: NodeJS.ProcessEnv): ShellFacts {
  const own = readOwnShell(path.join(path.dirname(released), OWN_SHELL_MANIFEST));
  if (own === undefined) {
    return { own, systemGlibc: undefined, library: 'absent' };
  }
  const added = (environment['LD_LIBRARY_PATH'] ?? '').split(':').filter((folder) => folder !== '');
  const found = [...added, ...LIBRARY_FOLDERS].some((folder) => fs.existsSync(path.join(folder, own.library)));
  return { own, systemGlibc: glibcOfThisRuntime(), library: found ? 'present' : 'absent' };
}

function readOwnShell(file: string): OwnShell | undefined {
  try {
    return parseOwnShell(parseJson(fs.readFileSync(file, 'utf8')));
  } catch {
    return undefined; // No such file: this package ships only the released program.
  }
}

function glibcOfThisRuntime(): string | undefined {
  // Without this the report looks up the machine's network interfaces too.
  Reflect.set(process.report, 'excludeNetwork', true);
  const report: unknown = process.report.getReport();
  const header = isRecord(report) ? report['header'] : undefined;
  const version = isRecord(header) ? header['glibcVersionRuntime'] : undefined;
  return typeof version === 'string' ? version : undefined;
}
