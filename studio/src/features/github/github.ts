import { prepareStudioBranch } from '../updates/githubUpdate';
import type { StudioRelease } from '../updates/release';
import { GitHubRequestError } from './githubErrors';
import { throwIfRateLimited } from '../auth/githubRateLimit';
import type { PublishSource, PublishReceipt } from '../../shared/publishSource';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import type { ReviewReceipt } from '../../../vendor/webstudio/shared/properties/publishReview';
import { parsePublishConnection } from '../../shared/publishConnection';
import { publishedAssetTree } from '../storage/publishedAssetTree';
import { treeChanges } from './treeChanges';
import { independentlyDeployed, syncableIncomingFile } from './syncPaths';
import { createSign } from 'node:crypto';
import { Data, Effect } from 'effect';
import { runOrThrow } from '../../../vendor/webstudio/electron/lib/effectEdge';
import { record, string } from '../../shared/validation';

export interface GitHubConfig {
  readonly appId: string;
  readonly installationId: string;
  readonly privateKey: string;
  readonly repository: string;
  readonly branch: string;
}
export interface RepositoryAccess {
  /** `behind: 'allowed'` opens the review on the draft's own base even when GitHub has moved on since. */
  review?(source: PublishSource, expectedHead: string, options: { readonly behind: 'allowed' | 'refused' }): Promise<Result<ReviewReceipt>>;
  commit(source: PublishSource, expectedHead: string): Promise<Result<PublishReceipt>>;
  incoming(base: string): Promise<IncomingChanges>;
  acceptBase(sha: string): Promise<void>;
}
export interface IncomingFile {
  readonly file: string;
  readonly before: string | null;
  readonly after: string | null;
}
export interface IncomingChanges {
  readonly sha: string;
  readonly files: readonly IncomingFile[];
}
/** A request to GitHub, or its reply, that cannot be used. `cause` is the error a Promise caller is thrown. */
export class GitHubFailure extends Data.TaggedError('GitHubFailure')<{ readonly cause: unknown }> {}

// What GitHub sends is read here: what a check refuses is a failure of the request, not a fault of Studio's.
function reply<Value>(read: () => Value): Effect.Effect<Value, GitHubFailure> {
  return Effect.try({ try: read, catch: (cause: unknown) => new GitHubFailure({ cause }) });
}

function request<Value>(send: (signal: AbortSignal) => Promise<Value>): Effect.Effect<Value, GitHubFailure> {
  return Effect.tryPromise({ try: send, catch: (cause: unknown) => new GitHubFailure({ cause }) });
}

/** The Promise edge: the error thrown is the one the step threw. */
function thrown<Value>(effect: Effect.Effect<Value, GitHubFailure>): Promise<Value> {
  return runOrThrow(effect, (failure) => (failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause))));
}

export class GitHubRepository {
  constructor(
    readonly config: GitHubConfig,
    private readonly transport: typeof fetch = (...args) => fetch(...args),
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(config.repository)) {
      throw new Error('Expected owner/repository');
    }
    if (!/^[\w./-]+$/.test(config.branch)) {
      throw new Error('Invalid branch');
    }
  }
  prepareStudioUpdate(release: StudioRelease) {
    const update = Effect.gen({ self: this }, function* () {
      const token = yield* this.tokenFor('direct');
      const head = yield* this.headOf(token);
      return yield* request(() =>
        prepareStudioBranch(
          this.config.repository,
          head,
          release,
          (endpoint, method, body) => thrown(this.call(endpoint, token, method, body)),
          this.config.branch,
        ),
      );
    });
    return thrown(update);
  }
  installationToken(workflow: 'direct' | 'pull-request' = 'direct'): Promise<string> {
    return thrown(this.tokenFor(workflow));
  }
  head(token: string): Promise<string> {
    return thrown(this.headOf(token));
  }
  read(file: string, ref: string, token: string): Promise<string> {
    return thrown(this.contentOf(file, ref, token));
  }
  private tokenFor(workflow: 'direct' | 'pull-request'): Effect.Effect<string, GitHubFailure> {
    return Effect.gen({ self: this }, function* () {
      const jwt = yield* reply(() => this.signedToken());
      const answer = yield* this.call(`/app/installations/${encodeURIComponent(this.config.installationId)}/access_tokens`, jwt, 'POST', {
        repositories: [this.config.repository.split('/')[1]],
        permissions: {
          contents: 'write',
          ...(workflow === 'pull-request' ? { pull_requests: 'write' } : {}),
        },
      });
      return yield* reply(() => string(record(answer)['token'], 500));
    });
  }
  private signedToken(): string {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: this.config.appId })).toString('base64url');
    const payload = `${header}.${body}`;
    const signer = createSign('RSA-SHA256');
    signer.update(payload);
    return `${payload}.${signer.sign(this.config.privateKey.replaceAll('\\n', '\n'), 'base64url')}`;
  }
  private headOf(token: string): Effect.Effect<string, GitHubFailure> {
    return this.call(`/repos/${this.config.repository}/git/ref/heads/${this.config.branch}`, token).pipe(
      Effect.flatMap((answer) => reply(() => string(record(record(answer)['object'])['sha'], 64))),
    );
  }
  private contentOf(file: string, ref: string, token: string): Effect.Effect<string, GitHubFailure> {
    const endpoint = `/repos/${this.config.repository}/contents/${file.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`;
    return this.call(endpoint, token).pipe(
      Effect.flatMap((answer) =>
        reply(() => {
          const result = record(answer);
          if (result['encoding'] !== 'base64') {
            throw new Error('Unsupported GitHub content encoding');
          }
          return Buffer.from(string(result['content'], 2_000_000), 'base64').toString('utf8');
        }),
      ),
    );
  }
  publishedAssets(sha: string) {
    const assets = Effect.gen({ self: this }, function* () {
      if (!/^[a-f0-9]{40}$/.test(sha)) {
        return yield* new GitHubFailure({ cause: new Error('Invalid published revision') });
      }
      const token = yield* this.tokenFor('direct');
      const tree = yield* this.call(`/repos/${this.config.repository}/git/trees/${sha}?recursive=1`, token);
      return yield* reply(() => publishedAssetTree(tree));
    });
    return thrown(assets);
  }
  async acceptBase(_sha: string): Promise<void> {
    /* Local baseline is written by the caller. */
  }
  incoming(base: string): Promise<IncomingChanges> {
    return thrown(this.incomingChanges(base));
  }
  private incomingChanges(base: string): Effect.Effect<IncomingChanges, GitHubFailure> {
    return Effect.gen({ self: this }, function* () {
      const token = yield* this.tokenFor('direct');
      const sha = yield* this.headOf(token);
      if (sha === base) {
        return { sha, files: [] };
      }
      const changes = yield* this.changedFiles(base, sha, token);
      const files: IncomingFile[] = [];
      for (const value of changes) {
        const change = yield* reply(() => record(value));
        files.push(...(yield* this.incomingFile(change, base, sha, token)));
      }
      return { sha, files };
    });
  }
  private changedFiles(base: string, sha: string, token: string): Effect.Effect<readonly unknown[], GitHubFailure> {
    return Effect.gen({ self: this }, function* () {
      const answer = yield* this.call(`/repos/${this.config.repository}/compare/${base}...${sha}`, token);
      const changes = yield* reply((): readonly unknown[] => {
        const comparison = record(answer);
        if (comparison['status'] !== 'ahead') {
          throw new Error('GitHub history diverged. Restore a shared ancestor before syncing.');
        }
        const rawChanges = comparison['files'];
        if (!Array.isArray(rawChanges)) {
          throw new Error('Invalid GitHub comparison');
        }
        return rawChanges;
      });
      if (changes.length < 300) {
        return changes;
      }
      const trees = yield* Effect.all(
        [base, sha].map((ref) => this.call(`/repos/${this.config.repository}/git/trees/${ref}?recursive=1`, token)),
        { concurrency: 'unbounded' },
      );
      return yield* reply(() => treeChanges(trees[0], trees[1]));
    });
  }
  private incomingFile(change: Record<string, unknown>, base: string, sha: string, token: string): Effect.Effect<IncomingFile[], GitHubFailure> {
    return Effect.gen({ self: this }, function* () {
      const paths = yield* reply(() => changedPaths(change));
      const files: IncomingFile[] = [];
      for (const { file, status } of paths) {
        if (independentlyDeployed(file)) {
          continue;
        }
        // Runtime/config changes need a fresh container with dependencies installed (syncPaths.ts).
        if (!syncableIncomingFile(file)) {
          const problem = `GitHub changed ${file}. Restart from a fresh repository revision before syncing runtime or binary changes.`;
          return yield* new GitHubFailure({ cause: new Error(problem) });
        }
        files.push({
          file,
          before: status === 'added' ? null : yield* this.contentOf(file, base, token),
          after: status === 'removed' ? null : yield* this.contentOf(file, sha, token),
        });
      }
      return files;
    });
  }
  publishConnection() {
    return thrown(this.connection('direct'));
  }
  reviewConnection() {
    return thrown(this.connection('pull-request'));
  }
  private connection(workflow: 'direct' | 'pull-request') {
    return this.tokenFor(workflow).pipe(
      Effect.map((token) => parsePublishConnection({ repository: this.config.repository, branch: this.config.branch, token })),
    );
  }
  private call(endpoint: string, token: string, method = 'GET', body?: unknown): Effect.Effect<unknown, GitHubFailure> {
    return request(async (interrupted) => {
      const response = await this.transport(`https://api.github.com${endpoint}`, {
        method,
        headers: {
          // i18n-ignore: HTTP header, not shown to a person.
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          // i18n-ignore: HTTP User-Agent, not shown to a person.
          'User-Agent': 'Astro-Studio',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([interrupted, AbortSignal.timeout(30_000)]),
      });
      if (!response.ok) {
        throwIfRateLimited(response);
        throw new GitHubRequestError(response.status);
      }
      const result: unknown = await response.json();
      return result;
    });
  }
}

// Treat each side of a rename separately so moving into/out of Studio or
// deployment configuration cannot hide a site deletion or addition.
function changedPaths(change: Record<string, unknown>) {
  const file = string(change['filename'], 500);
  const status = change['status'];
  return status === 'renamed'
    ? [
        { file: string(change['previous_filename'], 500), status: 'removed' },
        { file, status: 'added' },
      ]
    : [{ file, status }];
}
