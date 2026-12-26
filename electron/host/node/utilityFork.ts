// Work in a process of its own, as Electron's `utilityProcess.fork` gives it: the code editor's intelligence, the
// project's Prettier and the font reader call this instead, unchanged on both sides. A crash, a hang or a runaway heap
// then ends that process and nothing else.
//
// What `child_process.fork` does differently, and what is done about it here:
//   - The child listens on `process.parentPort`, which Node does not have: utilityParentPort.ts is loaded before the
//     child's own script and provides it over the channel.
//   - Electron's children take V8's flags wrapped (`--js-flags=--max-old-space-size=512`); Node's take them bare.
//   - A Node child outlives a parent that was killed; the same preload ends it when the channel closes. As in Electron,
//     a script that has run to its end does not end the process: it exits, or it is killed.
//   - Sending to a child that has gone is an `error` event in Node, which nobody listens for and which would end the
//     server; in Electron it is nothing. The `exit` event says it, so it is nothing here.
//
// A child is the same runtime as the server, so it is started with the server's allocator settings
// (desktop/bridge/serverAllocator.ts), which the server has dropped from its own environment by then.
//
// Under Bun the child is a Bun process. It ignores `--max-old-space-size` (JavaScriptCore has no such limit), so there
// only the callers' own time limits and the intelligence process's watch on its memory hold it.
import { fork, type ChildProcess, type ForkOptions, type Serializable } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { allocatorSettings } from '../../../desktop/bridge/serverAllocator';
import { assert } from '../../../shared/core/assert';

/** The options of Electron's `ForkOptions` that a call site passes, with Electron's meaning. */
export interface UtilityForkOptions {
  /** The process's title, where a system shows it. */
  readonly serviceName?: string;
  readonly execArgv?: readonly string[];
  readonly cwd?: string;
  /** Names to values, as `process.env` holds them. */
  readonly env?: object;
  /** One word for output and errors both, or `[stdin, stdout, stderr]`. Nothing is ever read from standard input. */
  readonly stdio?: string | readonly string[];
}

/** The parts of Electron's `UtilityProcess` in use. */
export interface UtilityChild {
  readonly pid: number | undefined;
  readonly stdout: NodeJS.ReadableStream | undefined;
  readonly stderr: NodeJS.ReadableStream | undefined;
  readonly postMessage: (message: unknown) => void;
  readonly on: (event: 'message', listener: (message: unknown) => void) => unknown;
  readonly once: (event: 'exit', listener: (code: number) => void) => unknown;
  /** Ends it at once, whatever it is doing. False when it had ended already. */
  readonly kill: () => boolean;
}

export interface UtilityFork {
  readonly fork: (module: string, args: readonly string[], options: UtilityForkOptions) => UtilityChild;
}

const PARENT_PORT = require.resolve('./utilityParentPort');
const JS_FLAGS = '--js-flags=';
/** The code a shell gives a program that could not be started. */
const NOT_STARTED_EXIT_CODE = 127;

export const nodeUtility: UtilityFork = {
  fork: (module, args, options) => {
    assert(path.isAbsolute(module), 'utilityFork: a script is named by its absolute path');
    // Held apart from the call: Node passes `windowsHide` on to spawn, though its types leave it out. Without it, a
    // server that has no console of its own opens a console window for every child on Windows.
    const environment = options.env ?? process.env;
    const forkOptions: ForkOptions & { readonly windowsHide: boolean } = {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...environment, ...allocatorSettings(process.platform, environment), WEBSTUDIO_SERVICE_NAME: options.serviceName ?? '' },
      execArgv: ['--require', PARENT_PORT, ...nodeFlags(options.execArgv ?? [])],
      // Structured cloning, as Electron's messages have: bytes, dates and maps arrive as themselves.
      serialization: 'advanced',
      stdio: childStdio(options.stdio ?? 'inherit'),
      windowsHide: true,
    };
    return utilityChild(fork(module, [...args], forkOptions));
  },
};

/** Electron's `--js-flags=<V8 flags>` as the flags themselves; any other argument is passed on. */
function nodeFlags(execArgv: readonly string[]): readonly string[] {
  return execArgv.flatMap((argument) =>
    argument.startsWith(JS_FLAGS)
      ? argument
          .slice(JS_FLAGS.length)
          .split(' ')
          .filter((flag) => flag.length > 0)
      : [argument],
  );
}

type Stdio = 'ignore' | 'inherit' | 'pipe';

function childStdio(stdio: string | readonly string[]): (Stdio | 'ipc')[] {
  const [output, errors] = typeof stdio === 'string' ? [stdio, stdio] : [stdio[1], stdio[2]];
  return ['ignore', stdioWord(output), stdioWord(errors), 'ipc'];
}

function stdioWord(word: string | undefined): Stdio {
  assert(word === 'ignore' || word === 'inherit' || word === 'pipe', `utilityFork: ${word ?? 'nothing'} is not a way to connect output`);
  return word;
}

function utilityChild(child: ChildProcess): UtilityChild {
  const ended = new Promise<number>((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? 128 + (signal === null ? 0 : os.constants.signals[signal])));
    // A child that never started has no `exit`; its caller waits for one all the same. Later errors are a failed send
    // or kill, and are followed by an exit of their own.
    child.on('error', () => {
      if (child.pid === undefined) {
        resolve(NOT_STARTED_EXIT_CODE);
      }
    });
  });
  return {
    get pid() {
      return child.pid;
    },
    stdout: child.stdout ?? undefined,
    stderr: child.stderr ?? undefined,
    postMessage: (message) => {
      assert(isSerializable(message), 'utilityFork: a message is a value');
      if (child.connected) {
        // The callback takes the error of a child that goes while this is on its way.
        child.send(message, () => undefined);
      }
    },
    on: (_event, listener) => child.on('message', listener),
    once: (_event, listener) => {
      void ended.then(listener);
    },
    // SIGKILL: the caller has given up on it, and what runs there may be a loop that hears no signal.
    kill: () => child.kill('SIGKILL'),
  };
}

/** What a channel carries: anything but nothing. A value that cannot be cloned throws where it is sent, as in Electron. */
function isSerializable(message: unknown): message is Serializable {
  return message !== undefined && message !== null && typeof message !== 'function' && typeof message !== 'symbol';
}
