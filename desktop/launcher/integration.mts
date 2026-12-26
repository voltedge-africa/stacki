// Making Webstudio known to the desktop: the menu entry, and which program opens a `webstudio://` link. Each system then
// starts the launcher with the link as an argument, and the launcher gives it to the server.
//
// Linux: a `.desktop` entry in the person's own applications folder. Windows: keys under `HKEY_CURRENT_USER`, which need
// no administrator. macOS reads both from the app bundle, so there is nothing to register (`desktop/scripts/macBundle.mts`).

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ProgramCall } from '../bridge/externalPrograms.ts';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';

const DESKTOP_FILE = 'webstudio.desktop';
const LINK_TYPE = 'x-scheme-handler/webstudio';
const WINDOWS_CLASS = 'HKCU\\Software\\Classes\\webstudio';

export interface IntegratedApp {
  readonly launcherCommand: readonly string[];
  readonly iconFile: string;
}

/** The text of the menu entry. `%u` is where the desktop puts the link or the folder. */
export function desktopEntry(app: IntegratedApp): string {
  return `${[
    '[Desktop Entry]',
    'Type=Application',
    'Name=Voltedge Webstudio',
    'GenericName=Website Builder',
    'Comment=Edit Astro sites visually',
    `Exec=${app.launcherCommand.map(quotedForExec).join(' ')} %u`,
    `Icon=${escapedValue(app.iconFile)}`,
    'Terminal=false',
    'Categories=Development;WebDevelopment;',
    `MimeType=${LINK_TYPE};inode/directory;`,
    // The name of the Neutralino program, which is what the window says it belongs to.
    'StartupWMClass=webstudio',
  ].join('\n')}\n`;
}

/** One argument of `Exec`: quoted as the specification says, with `%` doubled so that it is never a field code. */
function quotedForExec(argument: string): string {
  return escapedValue(`"${argument.replaceAll('%', '%%').replace(/["`$\\]/g, '\\$&')}"`);
}

/** Every value in the file has its backslashes read once more, before any quoting is looked at. */
function escapedValue(value: string): string {
  return value.replaceAll('\\', '\\\\');
}

export function windowsRegistryCalls(app: IntegratedApp, change: 'add' | 'remove'): readonly ProgramCall[] {
  if (change === 'remove') {
    return [{ program: 'reg.exe', args: ['delete', WINDOWS_CLASS, '/f'] }];
  }
  const command = `${app.launcherCommand.map((entry) => `"${entry}"`).join(' ')} "%1"`;
  const add = (key: string, ...value: readonly string[]): ProgramCall => ({ program: 'reg.exe', args: ['add', key, ...value, '/f'] });
  return [
    add(WINDOWS_CLASS, '/ve', '/d', 'URL:Webstudio project link'),
    // Its presence, empty, is what makes the class a link scheme.
    add(WINDOWS_CLASS, '/v', 'URL Protocol', '/d', ''),
    add(`${WINDOWS_CLASS}\\shell\\open\\command`, '/ve', '/d', command),
  ];
}

/** Where a Linux registration is written, and what runs the desktop's own programs: given, so no test touches the person's. */
export interface LinuxDesktop {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeFolder: string;
  /** Undefined when the program ran and said it worked, else what went wrong. */
  readonly run: (call: ProgramCall) => string | undefined;
}

/** Adds or removes the registration; undefined when it worked, else what went wrong. */
export function integrate(app: IntegratedApp, change: 'add' | 'remove'): string | undefined {
  switch (OPERATING_SYSTEM) {
    case 'macos':
      return 'on macOS the app bundle itself says which links it opens';
    case 'windows':
      return firstProblem(windowsRegistryCalls(app, change), runProgram);
    case 'linux':
      return integrateLinux(app, change, { environment: process.env, homeFolder: os.homedir(), run: runProgram });
  }
}

export function integrateLinux(app: IntegratedApp, change: 'add' | 'remove', desktop: LinuxDesktop): string | undefined {
  const folder = path.join(baseFolder(desktop, 'XDG_DATA_HOME', path.join('.local', 'share')), 'applications');
  const file = path.join(folder, DESKTOP_FILE);
  // Most desktops notice the new file by themselves, and some have no such program, so its outcome says nothing.
  const refresh: ProgramCall = { program: 'update-desktop-database', args: [folder] };
  if (change === 'remove') {
    fs.rmSync(file, { force: true });
    desktop.run(refresh);
    return forgetHandler(path.join(baseFolder(desktop, 'XDG_CONFIG_HOME', '.config'), 'mimeapps.list'));
  }
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, desktopEntry(app));
  const problem = firstProblem([{ program: 'xdg-mime', args: ['default', DESKTOP_FILE, LINK_TYPE] }], desktop.run);
  desktop.run(refresh);
  return problem;
}

// The XDG base folder a variable names, or its usual place: the specification reads an empty one as unset.
function baseFolder(desktop: LinuxDesktop, variable: 'XDG_DATA_HOME' | 'XDG_CONFIG_HOME', usual: string): string {
  const named = desktop.environment[variable];
  return named === undefined || named === '' ? path.join(desktop.homeFolder, usual) : named;
}

/** `xdg-mime` can choose a program for links and has no way to take the choice back, so its file is edited here. */
function forgetHandler(file: string): string | undefined {
  try {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const without = withoutHandler(text);
      if (without !== text) {
        // Written in place: many people keep this file as a link into a folder of settings.
        fs.writeFileSync(file, without);
      }
    }
    return undefined;
  } catch (error: unknown) {
    return `${file} could not be changed: ${String(error)}`;
  }
}

/** The person's list of default programs without ours for `webstudio://` links. Every other line, and every other program, stays. */
export function withoutHandler(text: string): string {
  return text
    .split('\n')
    .flatMap((line) => {
      const [type, programs] = line.split('=', 2);
      if (type?.trim() !== LINK_TYPE || programs === undefined) {
        return [line];
      }
      const others = programs.split(';').filter((program) => program.trim() !== '' && program.trim() !== DESKTOP_FILE);
      return others.length === 0 ? [] : [`${LINK_TYPE}=${others.join(';')};`];
    })
    .join('\n');
}

function firstProblem(calls: readonly ProgramCall[], run: LinuxDesktop['run']): string | undefined {
  for (const call of calls) {
    const problem = run(call);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

function runProgram(call: ProgramCall): string | undefined {
  const outcome = spawnSync(call.program, call.args, { encoding: 'utf8', windowsHide: true });
  return outcome.status === 0 ? undefined : `${call.program} failed: ${outcome.error?.message ?? outcome.stderr.trim()}`;
}
