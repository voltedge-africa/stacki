// i18n-ignore-file: server-side diagnostics the Studio server returns as received text; the server has no language provider and the browser shows them as the failure detail (docs/i18n-playbook.md section 3, text from a server).
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';
import { boundedText } from '../updates/catalog';
import { record, string } from '../../shared/validation';
import type { PublishConnection } from '../../shared/publishConnection';

export interface PublishedStatusTree {
  readonly sha: string;
  readonly files: ReadonlyMap<string, { readonly sha: string; readonly mode: string }>;
}

export const publishedStatusTree = Effect.fnUntraced(function* (
  connection: PublishConnection,
  transport: typeof fetch = fetch,
): Effect.fn.Return<PublishedStatusTree, PublishStepRejected> {
  const base = `https://api.github.com/repos/${connection.repository}`;
  const reference = yield* githubJSON(`${base}/git/ref/heads/${encodeURIComponent(connection.branch)}`, connection, transport);
  const sha = yield* step(() => statusRevision(record(record(reference)['object'])['sha']));
  const tree = yield* githubJSON(`${base}/git/trees/${sha}?recursive=1`, connection, transport);
  return { sha, files: yield* step(() => parsePublishedStatusFiles(tree)) };
});

export function parsePublishedStatusFiles(input: unknown): PublishedStatusTree['files'] {
  const value = record(input);
  const entries = value['tree'];
  // GitHub says itself when its tree listing is incomplete; a local listing is always whole.
  if (value['truncated'] !== false || !Array.isArray(entries)) {
    throw new Error('GitHub returned an incomplete publishing tree.');
  }
  const files = new Map<string, { readonly sha: string; readonly mode: string }>();
  for (const input of entries) {
    const entry = record(input);
    if (entry['type'] === 'tree') {
      continue;
    }
    if (entry['type'] !== 'blob' && entry['type'] !== 'commit') {
      throw new Error('Invalid publishing tree entry.');
    }
    const name = string(entry['path']);
    if (name.startsWith('/') || /[\\\x00-\x1f]/.test(name) || name.split('/').some((part) => ['', '.', '..', '.git'].includes(part.toLowerCase()))) {
      throw new Error('Invalid publishing path.');
    }
    const mode = string(entry['mode'], 6);
    if (!['100644', '100755', '120000', '160000'].includes(mode)) {
      throw new Error('Invalid publishing file mode.');
    }
    if (files.has(name)) {
      throw new Error('GitHub returned duplicate publishing paths.');
    }
    files.set(name, { sha: statusRevision(entry['sha']), mode });
  }
  return files;
}

export const deployedStatusRevision = Effect.fnUntraced(function* (
  endpoint: string,
  transport: typeof fetch = fetch,
): Effect.fn.Return<string, PublishStepRejected> {
  const url = yield* step(() => {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error('Invalid deployment status endpoint.');
    }
    return parsed;
  });
  const response = yield* step((interrupted) =>
    transport(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.any([interrupted, AbortSignal.timeout(10_000)]) }),
  );
  return yield* step(async () => statusRevision(record(await statusJSON(response, 1000))['sha']));
});

/** The Promise edge of `deployedStatusRevision`, which the contract test calls. */
export function readDeployedStatusRevision(endpoint: string, transport: typeof fetch = fetch): Promise<string> {
  return answer(deployedStatusRevision(endpoint, transport));
}

export function statusRevision(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-f0-9]{40}$/.test(input)) {
    throw new Error('Invalid publishing revision.');
  }
  return input;
}

function githubJSON(url: string, connection: PublishConnection, transport: typeof fetch): Effect.Effect<unknown, PublishStepRejected> {
  return step(async (interrupted) => {
    const response = await transport(url, {
      headers: { Authorization: `Bearer ${connection.token}`, Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([interrupted, AbortSignal.timeout(10_000)]),
    });
    return statusJSON(response, 32 * 1024 ** 2);
  });
}

async function statusJSON(response: Response, bytesMax: number): Promise<unknown> {
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Could not read publishing status.');
  }
  const value: unknown = JSON.parse(await boundedText(response, bytesMax));
  return value;
}
