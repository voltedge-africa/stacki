// One bounded run of the Netlify CLI that returns data: `netlify api <method>` for every read and for Add site.
// What the CLI prints is classified here and goes no further: its errors can quote requests, so only a reason
// crosses back to the caller.
import { PLATFORM_LIMITS } from '../../shared/core/limits';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { captureProcess } from '../lib/processRunner';
import { assert } from '../../shared/core/assert';
import { DISCOVERY_LIMITS, type ConnectionFailure } from '../../shared/properties/publishDiscovery';
import { netlifyEnvironment } from './publishEnvironment';
import { locatePublishExecutable } from './publishExecutable';

/**
 * Why a run failed: a connection problem, or Netlify answering no. `refused` is HTTP 422 (a site name that is taken
 * or not allowed), `not-found` HTTP 404, and `timeout` a run Webstudio stopped, whose request may still have landed.
 */
export type NetlifyFailure = ConnectionFailure | 'refused' | 'not-found' | 'timeout';

// A page of fifty sites is a few hundred KiB; four MiB leaves room for sites with long settings.
// A deploy runs the site's build, which may log a line per page.
const OUTPUT_BYTES_MAX = PLATFORM_LIMITS.stringUnitsMax;
// Only this much of a failed command's output is classified; the rest is discarded unread.
const FAILURE_CHARS_MAX = 8192;
const DATA_CHARS_MAX = 4096;

interface Run {
  readonly stdout: string;
  readonly stderr: string;
  readonly failure: { readonly code?: unknown; readonly killed?: boolean } | undefined;
}

/** A Netlify call that did not answer, reduced to why. */
export class NetlifyCallFailure extends Data.TaggedError('NetlifyCallFailure')<{ readonly reason: NetlifyFailure }> {}

export function classifyNetlifyFailure(error: { readonly code?: unknown; readonly killed?: boolean }, output: string): NetlifyFailure {
  assert(output.length <= 2 * FAILURE_CHARS_MAX + 1, 'Classified output stays bounded');
  if (error.code === 'ENOENT') {
    return 'missing-cli';
  }
  if (error.killed === true) {
    return 'timeout';
  }
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|getaddrinfo|fetch failed/i.test(output)) {
    return 'network';
  }
  if (/session has expired|\bUnauthorized\b|\bAccess Denied\b|\b401\b/i.test(output)) {
    return 'expired';
  }
  if (/authentication required|NOT_LOGGED_IN|not logged in/i.test(output)) {
    return 'signed-out';
  }
  if (/\bUnprocessable\b|\b422\b|must be unique|already (?:been )?(?:taken|exists)/i.test(output)) {
    return 'refused';
  }
  if (/\bNot Found\b|\b404\b/i.test(output)) {
    return 'not-found';
  }
  return 'unknown';
}

/** Calls one Netlify API method through the CLI, which holds the sign-in. Data travels as one JSON argument, never a shell string. */
export const netlifyCall = Effect.fnUntraced(function* (
  root: string,
  method: 'listAccountsForUser' | 'listSitesForAccount' | 'getSite' | 'createSiteInTeam',
  data: Readonly<Record<string, unknown>>,
): Effect.fn.Return<unknown, NetlifyCallFailure> {
  const payload = JSON.stringify(data);
  assert(payload.length <= DATA_CHARS_MAX, 'A Netlify API request stays small');
  const run = yield* runNetlify(root, ['api', method, '--data', payload]);
  if (run.failure !== undefined) {
    const reason = classifyNetlifyFailure(run.failure, failureText(run));
    // The API answers 401 both when nobody is signed in and when a sign-in has expired; `status` tells them apart.
    return yield* new NetlifyCallFailure({ reason: reason === 'expired' ? yield* signInProblem(root) : reason });
  }
  return yield* Effect.try({
    try: (): unknown => JSON.parse(run.stdout),
    catch: () => new NetlifyCallFailure({ reason: 'unknown' }),
  });
});

// `netlify status --json` prints NOT_LOGGED_IN when there is no sign-in, and for a dead one also says the session expired.
const signInProblem = Effect.fnUntraced(function* (root: string): Effect.fn.Return<'signed-out' | 'expired'> {
  const run = yield* runNetlify(root, ['status', '--json']);
  const output = failureText(run);
  if (/session has expired/i.test(output)) {
    return 'expired';
  }
  return output.includes('NOT_LOGGED_IN') ? 'signed-out' : 'expired';
});

function failureText(run: Run): string {
  return `${run.stderr.slice(0, FAILURE_CHARS_MAX)}\n${run.stdout.slice(0, FAILURE_CHARS_MAX)}`;
}

// Never fails: how the run ended is part of its answer, since a failed command's output is classified too.
const runNetlify = Effect.fnUntraced(function* (root: string, argumentsList: readonly string[]): Effect.fn.Return<Run> {
  // Windows resolves the CLI's entry before starting it, so a missing tool is found here.
  const resolved = yield* locatePublishExecutable(root, { executable: 'netlify', arguments: argumentsList, environment: {} }).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (resolved === undefined) {
    return { stdout: '', stderr: '', failure: { code: 'ENOENT' } };
  }
  return yield* captureProcess(
    {
      command: resolved.executable,
      args: resolved.arguments,
      cwd: root,
      env: netlifyEnvironment(),
      shell: false,
      input: 'none',
      timeoutMs: DISCOVERY_LIMITS.timeoutMs,
      lifetime: 'run',
      leftovers: 'keep',
      graceMs: 0,
    },
    OUTPUT_BYTES_MAX,
  ).pipe(
    Effect.match({
      onSuccess: (output): Run => ({ ...output, failure: undefined }),
      onFailure: (failure): Run => ({ stdout: failure.stdout, stderr: failure.stderr, failure }),
    }),
  );
});
