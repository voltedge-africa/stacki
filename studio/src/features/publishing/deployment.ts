import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';
import { record } from '../../shared/validation';

export function deploymentFromEnvironment() {
  const url = process.env['STUDIO_DEPLOYMENT_URL'];
  return url ? (sha: string) => waitForDeployment(url, sha) : undefined;
}

export function waitForDeployment(endpoint: string, sha: string, options: WaitOptions = {}): Promise<'live' | 'pending'> {
  return answer(awaitDeployment(endpoint, sha, options));
}

interface WaitOptions {
  readonly attempts?: number;
  readonly interval?: number;
  readonly transport?: typeof fetch;
}

const awaitDeployment = Effect.fnUntraced(function* (
  endpoint: string,
  sha: string,
  options: WaitOptions,
): Effect.fn.Return<'live' | 'pending', PublishStepRejected> {
  const url = yield* step(() => {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:' || !/^[a-f0-9]{40}$/.test(sha)) {
      throw new Error('Invalid deployment target');
    }
    return parsed;
  });
  const transport = options.transport ?? fetch;
  const attemptsMax = options.attempts ?? 120;
  const deadline = Date.now() + 360_000;
  for (let attempt = 0; attempt < attemptsMax && Date.now() < deadline; attempt++) {
    // A build in progress or a brief outage cannot confirm a live revision.
    const live = yield* step((interrupted) => confirms(transport, url, sha, interrupted)).pipe(Effect.orElseSucceed(() => false));
    if (live) {
      return 'live';
    }
    if (attempt + 1 < attemptsMax) {
      yield* Effect.sleep(options.interval ?? 3000);
    }
  }
  return 'pending';
});

async function confirms(transport: typeof fetch, url: URL, sha: string, interrupted: AbortSignal): Promise<boolean> {
  const response = await transport(url, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([interrupted, AbortSignal.timeout(5000)]),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    return false;
  }
  const body = await response.text();
  return body.length < 1000 && record(JSON.parse(body))['sha'] === sha;
}
