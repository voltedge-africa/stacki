// What closes the window when the server dies without running any code: SIGKILL, out of memory, a crash in a native
// module.
//
// A launcher that stayed to watch would be a whole JavaScript runtime, about 28 MB of memory of its own, for a thing
// that almost never happens. The guard is a program every system already has, blocked on a read, at about 0.2 MB. The
// server inherits the write end of a pipe and does not know it. The kernel closes that end when the process ends, in
// whatever way it ends; the guard then reads the end of its input and starts this launcher with `--after-server`, which
// cleans up (afterServer.mts). On macOS and Linux the guard is `xargs`; on Windows it is `cmd`, whose `set /p` waits
// for a line that never comes.
//
// The guard also runs after an orderly stop, and then finds nothing to do.

import { spawn } from 'node:child_process';
import type { Writable } from 'node:stream';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';
import { AFTER_SERVER_FLAG } from './launchArguments.mts';

/** Starts the guard and returns the pipe end the server has to inherit. The caller destroys its own copy after that. */
export function startGuard(launcherCommand: readonly string[]): Writable {
  const command = [...launcherCommand, AFTER_SERVER_FLAG];
  const guard =
    OPERATING_SYSTEM === 'windows'
      ? spawn('cmd.exe', ['/d', '/s', '/c', `"set /p ended= & ${command.map((entry) => `"${entry}"`).join(' ')}"`], {
          detached: true,
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
          windowsVerbatimArguments: true,
        })
      : spawn('xargs', command, { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  guard.unref();
  // The system has no such program: the app works, and a crash of the server leaves its window open.
  guard.on('error', (error) => console.error(`No guard for the server: ${error.message}`));
  guard.stdin.on('error', () => undefined);
  // One word, with no line end: BSD's xargs runs nothing for an empty input, and `set /p` would return at a line end.
  guard.stdin.write('ended');
  return guard.stdin;
}
