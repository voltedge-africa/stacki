// A message in a system box, for the moments when there is no window of ours to say it in.

import { spawn } from 'node:child_process';
import type { ProgramCall } from '../bridge/externalPrograms.ts';
import { OPERATING_SYSTEM, type OperatingSystem } from '../bridge/operatingSystem.ts';

/** The programs that can show `text`, best first. Which of them a Linux desktop has differs. */
export function messagePrograms(text: string, system: OperatingSystem): readonly ProgramCall[] {
  switch (system) {
    case 'macos':
      // The text is an argument of the script and never part of it, so nothing in it can be read as a command.
      return [{ program: 'osascript', args: ['-e', 'on run argv', '-e', 'display alert "Stacki" message (item 1 of argv)', '-e', 'end run', text] }];
    case 'windows':
      return [{ program: 'msg.exe', args: ['*', text] }];
    case 'linux':
      return [
        { program: 'zenity', args: ['--error', '--no-markup', '--title=Stacki', `--text=${text}`] },
        { program: 'kdialog', args: ['--title', 'Stacki', '--error', text] },
        { program: 'notify-send', args: ['--app-name=Stacki', 'Stacki', text] },
        { program: 'xmessage', args: ['-center', text] },
      ];
  }
}

/** Shows the message with the first program there is, and settles once it is showing. The box outlives this process. */
export async function showMessage(text: string): Promise<void> {
  console.error(text);
  for (const call of messagePrograms(text, OPERATING_SYSTEM)) {
    if (await starts(call)) {
      return;
    }
  }
}

function starts(call: ProgramCall): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(call.program, call.args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}
