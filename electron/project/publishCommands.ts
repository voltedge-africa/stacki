import { PLATFORM_LIMITS } from '../../shared/core/limits';
import { spawn } from 'node:child_process';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { runOrThrow, runProcess, runToResult, type ProcessError } from '../lib/processRunner';
import { PUBLISH_LIMITS } from '../../shared/properties/publishConfig';
import type { PublishConfig } from '../../shared/properties/publishConfig';
import { hostingCommand, scriptCommand } from '../../shared/properties/publishCommands';
import { locatePublishExecutable, type ExecutableCommand } from './publishExecutable';
import { deployWithWorkerAccount, requireWorkerReady, type WorkerConfigFailure } from './publishWorkerConfig';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { err, ok, type Result } from '../../shared/core/result';
import { netlifyEnvironment, publishEnvironment } from './publishEnvironment';
import { requireDeployScript, type DeployScriptMissing } from './publishCustom';
import { deployToNetlify, planNetlifyBuild, NetlifyDeployFailure } from './publishNetlifyDeploy';
import type { SiteFileFailure } from './publishSiteBuild';
import { DescribedError } from '../../shared/properties/describedError';

export { publishEnvironment };

/** A publish command that did not succeed. `problem` is the sentence a caller shows. */
export class PublishCommandFailure extends Data.TaggedError('PublishCommandFailure')<{ readonly problem: Described }> {}

/** What a publish that can be stopped is told about a command whose effects reach outside this computer. */
export interface CommandWatch {
  /** The program is about to start. */
  readonly started?: () => void;
  /**
   * The program has ended, though the run may still be waiting for what it left holding its output, which may be
   * sending something. Its exit code confirms nothing for that reason.
   */
  readonly exited?: (exitCode: number | undefined) => void;
  /** It did not succeed: told at once, before the run unwinds. */
  readonly failed?: (problem: Described) => void;
}

export const publishScripts = Effect.fnUntraced(function* (
  root: string,
  scripts: readonly string[],
  environment: Readonly<Record<string, string>> = {},
  withheld: readonly string[] = [],
  watch: CommandWatch = {},
): Effect.fn.Return<void, PublishCommandFailure> {
  for (const script of scripts) {
    yield* publishCommand(root, { ...scriptCommand(script), environment, withheld }, 'discard', watch);
  }
});

/** The Promise edge of `publishScripts`, for callers not yet converted. */
export function runPublishScripts(
  root: string,
  scripts: readonly string[],
  environment: Readonly<Record<string, string>> = {},
  withheld: readonly string[] = [],
): Promise<void> {
  return runOrThrow(publishScripts(root, scripts, environment, withheld), commandError);
}

function commandError(failure: PublishCommandFailure): DescribedError {
  return new DescribedError(failure.problem);
}

type HostingFailure = DeployScriptMissing | WorkerConfigFailure | NetlifyDeployFailure | SiteFileFailure | PublishCommandFailure;

/**
 * Whether the saved hosting can deploy from this site right now, asked before Publish builds or pushes anything. A Worker
 * uses requireWorkerReady, the same check Add Worker ends with, so setup and Publish cannot disagree about a site.
 */
export const requireHostingReady = Effect.fnUntraced(function* (root: string, config: PublishConfig): Effect.fn.Return<void, HostingFailure> {
  if (config.customHosting?.deploy === 'script') {
    yield* requireDeployScript(root, config.customHosting.script);
  } else if (config.hosting.provider === 'cloudflare-workers') {
    yield* requireWorkerReady(root);
  } else if (config.hosting.provider === 'netlify') {
    yield* planNetlifyBuild(root);
  }
});

export const deployToHosting = Effect.fnUntraced(function* (
  root: string,
  config: PublishConfig,
  environment: Readonly<Record<string, string>> = {},
  watch: CommandWatch = {},
): Effect.fn.Return<void, HostingFailure> {
  if (config.customHosting?.deploy === 'script') {
    // The same contract as the publish hooks: a package.json script by name, never a command from the settings file.
    return yield* publishScripts(root, [config.customHosting.script], environment, [], watch);
  }
  if (config.hosting.provider === 'none') {
    return yield* new PublishCommandFailure({ problem: described('error.publish.chooseHosting') });
  }
  if (config.hosting.provider === 'netlify') {
    // Netlify checks the site, picks how to build, and reads back which site it deployed (publishNetlifyDeploy.ts).
    return yield* deployToNetlify(root, config.hosting, (command) => publishCommand(root, command, 'keep', watch));
  }
  const command = hostingCommand(config.hosting);
  if (config.hosting.provider === 'cloudflare-workers') {
    yield* deployWithWorkerAccount(root, config.hosting.accountId, (configuration) =>
      publishCommand(root, { ...command, arguments: [...command.arguments, '--config', configuration] }, 'discard', watch).pipe(Effect.asVoid),
    );
  } else {
    yield* publishCommand(root, command, 'discard', watch);
  }
});

// The Promise edges, for callers not yet converted.

function hostingError(failure: HostingFailure): Error {
  if ('problem' in failure) {
    return new DescribedError(failure.problem);
  }
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

export async function checkHostingReady(root: string, config: PublishConfig): Promise<Result<void, Described>> {
  const result = await runToResult(requireHostingReady(root, config));
  if (result.ok) {
    return ok(undefined);
  }
  if ('problem' in result.error) {
    return err(result.error.problem);
  }
  // A config that could not be read for an expected reason is an answer; anything else is a fault and stays thrown.
  if (result.error.cause instanceof DescribedError) {
    return err(result.error.cause.problem);
  }
  throw hostingError(result.error);
}

export function deployHosting(root: string, config: PublishConfig, environment: Readonly<Record<string, string>> = {}): Promise<void> {
  return runOrThrow(deployToHosting(root, config, environment), hostingError);
}

/**
 * Run installed tools only: publishing must never implicitly download executable packages. A package manager may run
 * here too, when Worker setup adds the deploy tool to the site as a development dependency.
 */
export async function runPublishCommand(root: string, command: ExecutableCommand): Promise<void> {
  await runOrThrow(publishCommand(root, command, 'discard'), commandError);
}

/** The same run, returning standard output for a command that reports its result there. It stays in this process. */
export function runPublishCommandOutput(root: string, command: ExecutableCommand): Promise<string> {
  return runOrThrow(publishCommand(root, command, 'keep'), commandError);
}

/**
 * One publish command. It has a lifetime of its own, so closing the project never ends it; at its time limit the whole
 * tree is killed outright; a helper it leaves running once it has ended and let go of its output is left alone.
 */
export const publishCommand = Effect.fnUntraced(function* (
  root: string,
  command: ExecutableCommand,
  output: 'keep' | 'discard',
  watch: CommandWatch = {},
): Effect.fn.Return<string, PublishCommandFailure> {
  const resolved = yield* locatePublishExecutable(root, command).pipe(Effect.mapError((failure) => new PublishCommandFailure({ problem: failure.problem })));
  const prepared = prepareCommand(command, resolved);
  // Logs may contain credentials from third-party hooks. Keep them out of IPC and UI errors. A build may log a line per
  // page, so output is read and dropped however long it is. Only what is kept as the command's answer is held, up to
  // what one string can hold.
  const printed: string[] = [];
  let keptBytes = 0;
  const overflow = new AbortController();
  const keep = (text: string, stream: 'stdout' | 'stderr'): void => {
    if (output === 'keep' && stream === 'stdout' && !overflow.signal.aborted) {
      keptBytes += Buffer.byteLength(text);
      if (keptBytes > PLATFORM_LIMITS.stringUnitsMax) {
        overflow.abort();
      } else {
        printed.push(text);
      }
    }
  };
  watch.started?.();
  yield* runProcess(
    {
      command: prepared.executable,
      args: prepared.arguments,
      cwd: root,
      env: prepared.environment,
      shell: false,
      input: 'none',
      timeoutMs: PUBLISH_LIMITS.commandTimeoutMs,
      // The runner's own copy is not read; `keep` holds what is wanted.
      outputCharsMax: 1,
      onOutput: keep,
      onExit: (exit) => watch.exited?.(exit.exitCode),
      lifetime: 'run',
      leftovers: 'keep',
      graceMs: 0,
    },
    { signal: overflow.signal },
  ).pipe(
    Effect.mapError((failure) => new PublishCommandFailure({ problem: commandProblem(command.executable, failure) })),
    Effect.tapError((failure) => Effect.sync(() => watch.failed?.(failure.problem))),
  );
  return printed.join('');
});

function prepareCommand(command: ExecutableCommand, resolved: { readonly executable: string; readonly arguments: readonly string[] }) {
  const inherited = command.executable === 'netlify' ? netlifyEnvironment() : publishEnvironment();
  for (const name of command.withheld ?? []) {
    delete inherited[name];
  }
  const environment = {
    ...inherited,
    ...command.environment,
    CI: 'true',
    NO_COLOR: '1',
    npm_config_yes: 'false',
  };
  const argumentsList = [...resolved.arguments];
  const token = process.env['VERCEL_TOKEN'];
  if (command.executable === 'vercel' && token) {
    argumentsList.push('--token', token);
  }
  return { executable: resolved.executable, arguments: argumentsList, environment };
}

function commandProblem(executable: string, failure: ProcessError): Described {
  switch (failure._tag) {
    case 'ProcessSpawnError':
      return described('publish.command.startFailed', { executable });
    case 'ProcessExitError':
      return described('publish.command.exitFailed', { executable, code: failure.exitCode === undefined ? 'null' : String(failure.exitCode) });
    case 'ProcessTimeoutError':
      return described('publish.command.timeLimit');
    case 'ProcessCancelledError':
      // Nothing outside can cancel the run, so the cancel is its own: the answer outgrew one string.
      return described('publish.command.outputLimit');
    default: {
      const exhaustive: never = failure;
      return exhaustive;
    }
  }
}

export function stopPublishProcess(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      const cleanup = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      cleanup.on('error', () => undefined);
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // The command may have exited between its timeout and process-group cleanup.
  }
}
