import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { captureProcess, type ProcessCaptureFailure } from '../lib/processRunner';
import { assert } from '../../shared/core/assert';
import { DISCOVERY_LIMITS, type ConnectionFailure } from '../../shared/properties/publishDiscovery';
import { locatePublishExecutable } from './publishExecutable';
import { publishEnvironment } from './publishCommands';

/** A failed read command, reduced to why it failed. The CLI's output stays in this process. */
export class DiscoveryCommandError extends Data.TaggedError('DiscoveryCommandError')<{ readonly reason: ConnectionFailure; readonly message: string }> {
  constructor(reason: ConnectionFailure, executable: string) {
    super({ reason, message: `Could not read ${executable} accounts (${reason}).` });
  }
}

/** A provider answered with something that cannot be used. `cause` is the parser's error, thrown to a Promise caller. */
export class ProviderReplyFailure extends Data.TaggedError('ProviderReplyFailure')<{ readonly cause: unknown }> {}

export type ProviderFailure = DiscoveryCommandError | ProviderReplyFailure;

/** Reads a provider's answer: what a parser refuses is that provider's failure, not a fault of Webstudio's. */
export function readReply<Value>(parse: () => Value): Effect.Effect<Value, ProviderReplyFailure> {
  return Effect.try({ try: parse, catch: (cause: unknown) => new ProviderReplyFailure({ cause }) });
}

/** The error a Promise caller is thrown. */
export function providerError(failure: ProviderFailure): Error {
  if (failure instanceof DiscoveryCommandError) {
    return failure;
  }
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

// Only this much of a failed command's error output is classified; the rest is discarded unread.
const FAILURE_CHARS_MAX = 8192;
// A list of accounts or projects is a few hundred KiB at most.
const OUTPUT_BYTES_MAX = 1_048_576;

/** Only fixed read commands reach this runner; credentials never reach renderer diagnostics. */
export const providerCommand = Effect.fnUntraced(function* (
  root: string,
  executable: 'wrangler' | 'vercel' | 'gh',
  argumentsList: readonly string[],
): Effect.fn.Return<unknown, ProviderFailure> {
  // Windows resolves the CLI's entry before starting it, so a missing tool is found here.
  const resolved =
    executable === 'gh'
      ? { executable: 'gh', arguments: argumentsList }
      : yield* locatePublishExecutable(root, { executable, arguments: argumentsList, environment: {} }).pipe(
          Effect.mapError(() => new DiscoveryCommandError('missing-cli', executable)),
        );
  const args = [...resolved.arguments];
  if (executable === 'vercel' && process.env['VERCEL_TOKEN']) {
    args.push('--token', process.env['VERCEL_TOKEN']);
  }
  const output = yield* captureProcess(
    {
      command: resolved.executable,
      args,
      cwd: root,
      env: { ...publishEnvironment(), CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' },
      shell: false,
      input: 'none',
      timeoutMs: DISCOVERY_LIMITS.timeoutMs,
      lifetime: 'run',
      leftovers: 'keep',
      graceMs: 0,
    },
    OUTPUT_BYTES_MAX,
  ).pipe(Effect.mapError((failure) => new DiscoveryCommandError(commandReason(failure), executable)));
  // A parser's error quotes what it could not read, and `auth token` prints a token: it is not passed on.
  return yield* readReply((): unknown => {
    try {
      const value: unknown = JSON.parse(output.stdout);
      return value;
    } catch {
      throw new Error(`${executable} answered with something that is not JSON.`);
    }
  });
});

function commandReason(failure: ProcessCaptureFailure): ConnectionFailure {
  return classifyCommandFailure(failure, `${failure.stderr.slice(0, FAILURE_CHARS_MAX)}\n${failure.stdout.slice(0, FAILURE_CHARS_MAX)}`);
}

/**
 * Why a provider CLI failed, from its exit and what it printed. Vercel prints "No existing
 * credentials found" when signed out and "The specified token is not valid" for an expired or
 * revoked login; Wrangler and gh print "not authenticated" / "not logged in" phrases.
 */
export function classifyCommandFailure(error: { readonly code?: unknown; readonly killed?: boolean }, output: string): ConnectionFailure {
  assert(output.length <= 2 * FAILURE_CHARS_MAX + 1, 'Classified output stays bounded');
  if (error.code === 'ENOENT') {
    return 'missing-cli';
  }
  if (error.killed === true) {
    // The discovery timeout killed it: the provider did not answer in time.
    return 'network';
  }
  if (/token[^\n]{0,80}\b(?:not valid|invalid|expired|revoked)\b|\b(?:invalid|expired) token\b|NOT_AUTHORIZED|\((?:401|403)\)/i.test(output)) {
    return 'expired';
  }
  if (/no existing credentials|not (?:logged|signed) in|not authenticated|run [`'"]?(?:vercel|wrangler) login/i.test(output)) {
    return 'signed-out';
  }
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|could not be resolved|internet connectivity|fetch failed/i.test(output)) {
    return 'network';
  }
  return 'unknown';
}
