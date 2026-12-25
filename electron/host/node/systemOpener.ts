// Handing a web address or a file to the system the server runs on: Electron's `shell.openExternal` and
// `shell.showItemInFolder`, for a server with no desktop shell attached (which has its own, desktop/bridge).
//
// Every program is started with a list of arguments and no shell, so an address, which can come from the site being
// edited, is only ever an address. Nothing is waited for: the opener is the person's own program. A computer without a
// desktop has none, and the log says so, since nothing on a screen can.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCommand, type RunCommand } from './command';

interface OpenerCall {
  readonly command: string;
  readonly args: readonly string[];
}

/** How long the file manager may take to answer over D-Bus before the folder alone is opened. */
const FILE_MANAGER_MS = 5_000;

/** The program that opens a web address or a folder on `platform`. */
export function openerOf(target: string, platform: NodeJS.Platform): OpenerCall {
  if (platform === 'darwin') {
    return { command: 'open', args: [target] };
  }
  if (platform === 'win32') {
    // Not `cmd /c start`, which reads `&` in an address as the end of the command.
    return /^https?:|^mailto:/i.test(target)
      ? { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', target] }
      : { command: 'explorer.exe', args: [target] };
  }
  return { command: 'xdg-open', args: [target] };
}

export function openWithSystem(target: string): void {
  const { command, args } = openerOf(target, process.platform);
  const child = spawn(command, [...args], { stdio: 'ignore', detached: true });
  child.on('error', (error) => console.warn(`[server] could not open ${target}:`, error.message));
  child.unref();
}

/** Shows `file` in the file manager, selected where the system can do that. */
export async function showInFolder(file: string, run: RunCommand = runCommand): Promise<void> {
  if (process.platform === 'darwin') {
    await run({ command: 'open', args: ['-R', file], timeoutMs: FILE_MANAGER_MS });
    return;
  }
  if (process.platform === 'win32') {
    // It exits 1 even when it opened the folder, so its answer says nothing.
    await run({ command: 'explorer.exe', args: [`/select,${file}`], timeoutMs: FILE_MANAGER_MS });
    return;
  }
  // `dbus-send` splits an array argument at commas, so a comma in the name is written encoded.
  const address = pathToFileURL(file).href.replaceAll(',', '%2C');
  const shown = await run({
    command: 'dbus-send',
    args: [
      '--session',
      '--print-reply',
      '--dest=org.freedesktop.FileManager1',
      '/org/freedesktop/FileManager1',
      'org.freedesktop.FileManager1.ShowItems',
      `array:string:${address}`,
      'string:',
    ],
    timeoutMs: FILE_MANAGER_MS,
  });
  if (!shown.ok || shown.value.exitCode !== 0) {
    openWithSystem(path.dirname(file));
  }
}
