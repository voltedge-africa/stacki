// A message in a system box, for the moments when there is no window of ours to say it in.

import { spawn } from 'node:child_process';
import type { ProgramCall } from '../bridge/externalPrograms.ts';
import { OPERATING_SYSTEM, type OperatingSystem } from '../bridge/operatingSystem.ts';

/** The programs that can show `text`, best first. Which of them a Linux desktop has differs. */
export function messagePrograms(text: string, system: OperatingSystem): readonly ProgramCall[] {
  switch (system) {
    case 'macos':
      // The text is an argument of the script and never part of it, so nothing in it can be read as a command.
      return [{ program: 'osascript', args: ['-e', 'on run argv', '-e', 'display alert "Webstudio" message (item 1 of argv)', '-e', 'end run', text] }];
    case 'windows':
      return [{ program: 'msg.exe', args: ['*', text] }];
    case 'linux':
      return [
        { program: 'zenity', args: ['--error', '--no-markup', '--title=Webstudio', `--text=${text}`] },
        { program: 'kdialog', args: ['--title', 'Webstudio', '--error', text] },
        { program: 'notify-send', args: ['--app-name=Webstudio', 'Webstudio', text] },
        { program: 'xmessage', args: ['-center', text] },
      ];
  }
}

/**
 * Shows the message, and settles once the person has closed it.
 *
 * Why it waits: a program that started has not shown anything yet. `zenity` without a usable display starts, and then ends
 * with a failure, and so does `notify-send` where nothing takes notifications. Only how it ended says whether the person
 * was told, and if not the next program is tried.
 */
export async function showMessage(text: string): Promise<void> {
  console.error(text);
  for (const call of messagePrograms(text, OPERATING_SYSTEM)) {
    if (await showsWith(call)) {
      return;
    }
  }
}

function showsWith(call: ProgramCall): Promise<boolean> {
  return new Promise((resolve) => {
    // A box closed by its X was read as well. `zenity` calls that a failure unless it is told not to.
    const environment = { ...process.env, ZENITY_ESC: '0' };
    // In a group of its own, so that a signal to this program does not take the message off the screen.
    const child = spawn(call.program, call.args, { detached: true, env: environment, stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
}
