// Opening things outside Webstudio: a web address in the browser, a file in the file manager.
//
// Why not Neutralino's own `os.open`: it builds a shell command, `xdg-open "<url>"`, by joining strings. An address that
// holds `$(…)` runs as a command, and the address can come from the site being edited. Here every program is started
// with an argument list and no shell, so an address is only ever an address. The server runs on the same computer as the
// window, so starting the program from here is the same thing to the person.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPERATING_SYSTEM, type OperatingSystem } from './operatingSystem.ts';
import { failure, success, type ShellResult } from './shellResult.ts';

const OPENED_PROTOCOLS = ['http:', 'https:', 'mailto:'] as const;
/** The file manager answers over D-Bus at once, or is being started; after this it is asked the simpler way. */
const FILE_MANAGER_MS_MAX = 5_000;

export interface ProgramCall {
  readonly program: string;
  readonly args: readonly string[];
}

/** The program that opens `url` on `system`, or why it may not be opened. */
export function externalUrlProgram(url: string, system: OperatingSystem): ShellResult<ProgramCall> {
  const parsed = URL.parse(url);
  if (parsed === null || !OPENED_PROTOCOLS.some((protocol) => protocol === parsed.protocol)) {
    return failure({ kind: 'invalid', message: 'only web and mail addresses can be opened' });
  }
  switch (system) {
    case 'macos':
      return success({ program: 'open', args: [parsed.href] });
    case 'windows':
      // Not `cmd /c start`, which reads `&` in an address as the end of the command.
      return success({ program: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', parsed.href] });
    case 'linux':
      return success({ program: 'xdg-open', args: [parsed.href] });
  }
}

/** The programs that show `file` in its folder, best first. */
export function fileManagerPrograms(file: string, system: OperatingSystem): readonly ProgramCall[] {
  switch (system) {
    case 'macos':
      return [{ program: 'open', args: ['-R', file] }];
    case 'windows':
      return [{ program: 'explorer.exe', args: [`/select,${file}`] }];
    case 'linux': {
      // `dbus-send` splits an array argument at commas, so a comma in the name has to be written encoded.
      const url = pathToFileURL(file).href.replaceAll(',', '%2C');
      const target = ['--session', '--print-reply', '--dest=org.freedesktop.FileManager1', '/org/freedesktop/FileManager1'];
      return [
        { program: 'dbus-send', args: [...target, 'org.freedesktop.FileManager1.ShowItems', `array:string:${url}`, 'string:'] },
        { program: 'xdg-open', args: [path.dirname(file)] },
      ];
    }
  }
}

export async function openExternalUrl(url: string): Promise<ShellResult<undefined>> {
  const call = externalUrlProgram(url, OPERATING_SYSTEM);
  return call.ok ? await start(call.value) : call;
}

export async function showInFileManager(file: string): Promise<ShellResult<undefined>> {
  if (!path.isAbsolute(file)) {
    return failure({ kind: 'invalid', message: 'the path is not absolute' });
  }
  if (!fs.existsSync(file)) {
    return failure({ kind: 'invalid', message: 'there is nothing at that path' });
  }
  const calls = fileManagerPrograms(file, OPERATING_SYSTEM);
  for (const call of calls) {
    // Explorer exits with 1 even when it worked, and the last way has nothing after it, so only the others are judged.
    const last = call === calls.at(-1);
    const outcome = last ? await start(call) : await run(call);
    if (outcome.ok || last) {
      return outcome;
    }
  }
  return failure({ kind: 'program', message: 'no file manager' });
}

/** Starts a program that outlives Webstudio (a browser), and settles once it has started. */
function start(call: ProgramCall): Promise<ShellResult<undefined>> {
  return new Promise((resolve) => {
    const child = spawn(call.program, call.args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', (error) => resolve(failure({ kind: 'program', message: `${call.program}: ${error.message}` })));
    child.once('spawn', () => {
      child.unref();
      resolve(success(undefined));
    });
  });
}

/** Runs a program to its end, and says whether it did its work. */
function run(call: ProgramCall): Promise<ShellResult<undefined>> {
  return new Promise((resolve) => {
    const child = spawn(call.program, call.args, { stdio: 'ignore', timeout: FILE_MANAGER_MS_MAX, windowsHide: true });
    child.once('error', (error) => resolve(failure({ kind: 'program', message: `${call.program}: ${error.message}` })));
    child.once('exit', (code) =>
      resolve(code === 0 ? success(undefined) : failure({ kind: 'program', message: `${call.program} exited with ${String(code)}` })),
    );
  });
}
