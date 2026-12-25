import { record, text } from '../../shared/core/boundary';
import {
  discoveryList,
  discoveryIdentifier,
  discoveryLabel,
  DISCOVERY_LIMITS,
  type PublishAccount,
  type PublishProject,
} from '../../shared/properties/publishDiscovery';
import * as Effect from 'effect/Effect';
import { providerCommand, readReply, ProviderReplyFailure, type ProviderFailure } from './publishDiscoveryCommand';

// Pages uses ten entries per page, matching Wrangler's own project listing.
const PROJECTS_PER_PAGE = 10;
const PROJECT_PAGES_MAX = Math.ceil(DISCOVERY_LIMITS.itemsMax / PROJECTS_PER_PAGE);

export const findCloudflareAccounts = Effect.fnUntraced(function* (root: string): Effect.fn.Return<readonly PublishAccount[], ProviderFailure> {
  const answer = yield* providerCommand(root, 'wrangler', ['whoami', '--json']);
  return yield* readReply(() =>
    discoveryList(record(answer)['accounts']).map((entry) => {
      const value = record(entry);
      return { id: discoveryIdentifier(value['id']), name: discoveryLabel(value['name']) };
    }),
  );
});

/** The headers of one signed-in reader of Cloudflare's API. */
export const signInCloudflare = Effect.fnUntraced(function* (root: string): Effect.fn.Return<Readonly<Record<string, string>>, ProviderFailure> {
  const answer = yield* providerCommand(root, 'wrangler', ['auth', 'token', '--json']);
  return yield* readReply(() => cloudflareHeaders(record(answer)));
});

export const findCloudflarePages = Effect.fnUntraced(function* (root: string, account: string): Effect.fn.Return<readonly PublishProject[], ProviderFailure> {
  const headers = yield* signInCloudflare(root);
  const projects: PublishProject[] = [];
  for (let page = 1; page <= PROJECT_PAGES_MAX; page++) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects`;
    const answer = yield* cloudflareRead(`${endpoint}?per_page=${PROJECTS_PER_PAGE}&page=${page}`, headers);
    const last = yield* readReply(() => takeCloudflarePage(answer, account, page, projects));
    if (last) {
      return projects;
    }
  }
  return yield* readReply((): never => {
    throw new Error('Cloudflare has too many projects to list. Use manual configuration.');
  });
});

// Adds one page's projects and says whether it was the last.
function takeCloudflarePage(answer: unknown, account: string, page: number, projects: PublishProject[]): boolean {
  const result = record(answer);
  if (result['success'] !== true) {
    throw new Error('Cloudflare could not list Pages projects. Check account permissions.');
  }
  const values = discoveryList(result['result']);
  projects.push(...values.map((value) => parseCloudflareProject(value, account)));
  discoveryList(projects);
  const info = result['result_info'];
  if (info !== undefined) {
    const pages = record(info)['total_pages'];
    if (typeof pages === 'number' && Number.isSafeInteger(pages) && pages <= page) {
      return true;
    }
  }
  return values.length < PROJECTS_PER_PAGE;
}

export function parseCloudflareProject(input: unknown, account: string): PublishProject {
  const value = record(input);
  const name = discoveryIdentifier(value['name']);
  const build = record(value['build_config'] ?? {});
  return {
    name,
    hosting: {
      provider: 'cloudflare',
      accountId: discoveryIdentifier(account),
      project: name,
      branch: text(value['production_branch']),
      directory: text(build['destination_dir'] || 'dist').replace(/^\.\//, ''),
    },
  };
}

export function cloudflareHeaders(credentials: Record<string, unknown>): Readonly<Record<string, string>> {
  if (credentials['type'] === 'api_key') {
    return {
      'X-Auth-Key': credential(credentials['key']),
      'X-Auth-Email': credential(credentials['email']),
    };
  }
  if (credentials['type'] !== 'oauth' && credentials['type'] !== 'api_token') {
    throw new Error('Unsupported Cloudflare authentication. Sign in with wrangler login.');
  }
  // i18n-ignore: HTTP header value or request path, protocol text.
  return { Authorization: `Bearer ${credential(credentials['token'])}` };
}
function credential(input: unknown): string {
  const value = text(input);
  if (!/^[\x21-\x7e]{1,8192}$/.test(value)) {
    throw new Error('Invalid Cloudflare credential. Sign in again.');
  }
  return value;
}

/** One read of Cloudflare's API, given up at the discovery limit. */
export function cloudflareRead(url: string, headers: Readonly<Record<string, string>>): Effect.Effect<unknown, ProviderReplyFailure> {
  return Effect.tryPromise({
    try: (signal) => readCloudflare(url, headers, signal),
    catch: (cause: unknown) => new ProviderReplyFailure({ cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: DISCOVERY_LIMITS.timeoutMs,
      orElse: () => Effect.fail(new ProviderReplyFailure({ cause: new Error('Cloudflare did not answer in time.') })),
    }),
  );
}

async function readCloudflare(url: string, headers: Readonly<Record<string, string>>, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    headers,
    redirect: 'error',
    signal,
  });
  if (!response.ok || !response.body) {
    throw new Error('Cloudflare could not list projects. Check your sign-in and connection.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (let count = 0; count < 8192; count++) {
      const part = await reader.read();
      if (part.done) {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return value;
      }
      const chunk: unknown = part.value;
      if (!(chunk instanceof Uint8Array)) {
        throw new Error('Invalid Cloudflare response stream.');
      }
      bytes += chunk.byteLength;
      if (bytes > 1_048_576) {
        throw new Error('Cloudflare response exceeds 1 MiB.');
      }
      chunks.push(chunk);
    }
    throw new Error('Cloudflare response exceeds the stream limit.');
  } finally {
    await reader.cancel();
  }
}

export const findCloudflareWorkers = Effect.fnUntraced(function* (root: string, account: string): Effect.fn.Return<readonly PublishProject[], ProviderFailure> {
  const headers = yield* signInCloudflare(root);
  const answer = yield* cloudflareRead(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts`, headers);
  return yield* readReply(() => {
    const result = record(answer);
    if (result['success'] !== true) {
      throw new Error('Cloudflare could not list Workers. Check account permissions.');
    }
    return discoveryList(result['result']).map((input): PublishProject => {
      const name = discoveryIdentifier(record(input)['id']);
      return { name, hosting: { provider: 'cloudflare-workers', accountId: account, project: name } };
    });
  });
});
