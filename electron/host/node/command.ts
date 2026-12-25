// One short-lived system program run to its end: the way the host modules beside this one reach what an operating
// system offers only as a command (`osascript`, `security`, `secret-tool`, PowerShell). Not for the project's own
// tools: those have a whole tree to stop and run through electron/lib/processRunner.ts, which this folder may not
// import (each module here stands alone, so it can move with the server).
//
// Secrets and paths go in through standard input or the environment, never built into a script's text: nothing the
// person typed can then change what runs, and a secret is not in the argument list other processes can read.
import { spawn } from 'node:child_process';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { assert } from '../../../shared/core/assert';
import { err, ok, type Result } from '../../../shared/core/result';

export interface CommandRequest {
  readonly command: string;
  readonly args: readonly string[];
  /** Written to the program's standard input, which is then closed. Without it the program reads nothing. */
  readonly input?: string;
  /** Added to this process's environment. */
  readonly environment?: Readonly<Record<string, string>>;
  readonly workingDirectory?: string;
  /** How the program writes: `utf16le` for `cmd /u`, UTF-8 for everything else. */
  readonly outputEncoding?: 'utf8' | 'utf16le';
  readonly timeoutMs: number;
}

export interface CommandEnd {
  /** Undefined when a signal ended it. */
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

/** `not-started`: there is no such program here (`ENOENT`), or it may not be run. */
type CommandFailure = { readonly kind: 'not-started'; readonly code: string } | { readonly kind: 'timeout' };

export type RunCommand = (request: CommandRequest) => Promise<Result<CommandEnd, CommandFailure>>;

class CommandStopped extends Data.TaggedError('CommandStopped')<{ readonly failure: CommandFailure }> {}

export const runCommand: RunCommand = (request) => {
  assert(request.timeoutMs > 0, 'runCommand: a run has a time limit');
  const late = Effect.fail(new CommandStopped({ failure: { kind: 'timeout' } }));
  return Effect.runPromise(
    toEnd(request).pipe(
      Effect.timeoutOrElse({ duration: request.timeoutMs, orElse: () => late }),
      Effect.match({ onSuccess: (end): Result<CommandEnd, CommandFailure> => ok(end), onFailure: (stopped) => err(stopped.failure) }),
    ),
  );
};

function toEnd(request: CommandRequest): Effect.Effect<CommandEnd, CommandStopped> {
  return Effect.callback<CommandEnd, CommandStopped>((resume) => {
    const child = spawn(request.command, [...request.args], {
      ...(request.workingDirectory === undefined ? {} : { cwd: request.workingDirectory }),
      env: { ...process.env, ...request.environment },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    // A program that ends before it has read its input breaks the pipe; its exit code says what happened.
    child.stdin.on('error', () => undefined);
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (child.pid === undefined) {
        resume(Effect.fail(new CommandStopped({ failure: { kind: 'not-started', code: error.code ?? 'UNKNOWN' } })));
      }
    });
    child.once('close', (code) => {
      const encoding = request.outputEncoding ?? 'utf8';
      resume(
        Effect.succeed({ exitCode: code ?? undefined, stdout: Buffer.concat(stdout).toString(encoding), stderr: Buffer.concat(stderr).toString(encoding) }),
      );
    });
    child.stdin.end(request.input ?? '');
    // Reached at the time limit. The program is doing one small thing for this one caller, so it is ended at once.
    return Effect.sync(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    });
  });
}

/** Windows' own PowerShell, by its full path: a `powershell` found on PATH may be anything. */
function powerShellProgram(environment: NodeJS.ProcessEnv): string {
  const system = environment['SystemRoot'] ?? 'C:\\Windows';
  return `${system}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/**
 * A PowerShell script as a command. Scripts use single quotes only: the whole script is one argument, and a double
 * quote inside it would need Windows' own escaping.
 */
export function powerShellCommand(
  script: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): { readonly command: string; readonly args: readonly string[] } {
  // Without this, a failing cmdlet prints its error and the script carries on to exit 0. Output is UTF-8 whatever the
  // computer's own code page is.
  const text = ["$ErrorActionPreference = 'Stop'", '[Console]::OutputEncoding = [Text.Encoding]::UTF8', ...script].join('; ');
  assert(!text.includes('"'), 'powerShellCommand: a script holds no double quote');
  return { command: powerShellProgram(environment), args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', text] };
}
