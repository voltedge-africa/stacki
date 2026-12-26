import { gitWorkspaceBranch } from '../history/gitWorkspaceContract';
import { gitWorkspaceContext, gitWorkspaceRun } from '../history/gitWorkspaceObjects';
import { readGitWorkspace } from '../history/gitWorkspaceStorage';
import { publishGitWorkspace, importWorkspaceHead } from '../history/gitWorkspacePublish';
import type { GitHubRepository, RepositoryAccess } from './github';
import type { RemoteRepository } from './remoteRepository';
import type { PublishSource } from '../publishing/publishSource';
import { Effect } from 'effect';
import { pushPublish } from './nativePublish';
import { pushReview } from './nativeReview';
import { ok, type Result } from '../../../vendor/webstudio/shared/core/result';
import { attempt, studioResult, toResult, type StudioFailure } from '../publishing/publishFailure';
import type { PublishReceipt } from '../../shared/publishSource';
import type { ReviewReceipt } from '../../../vendor/webstudio/shared/properties/publishReview';

/** Keep Node's Git transport out of the Worker bundle that owns the GitHub App private key. */
export class NativeRepository implements RepositoryAccess {
  constructor(
    private readonly access: GitHubRepository | RemoteRepository,
    private readonly root?: string,
  ) {}
  async historyConnection() {
    const connection = await this.access.publishConnection();
    const workspace = this.root ? await readGitWorkspace(this.root) : undefined;
    return connection.ok && workspace ? ok({ ...connection.value, branch: workspace.branch }) : connection;
  }
  incoming(base: string) {
    return this.access.incoming(base);
  }
  acceptBase(sha: string) {
    return this.access.acceptBase(sha);
  }
  review(source: PublishSource, expectedHead: string, options: { readonly behind: 'allowed' | 'refused' }): Promise<Result<ReviewReceipt>> {
    return toResult(this.reviewSource(source, expectedHead, options));
  }
  commit(source: PublishSource, expectedHead: string): Promise<Result<PublishReceipt>> {
    return toResult(this.commitSource(source, expectedHead));
  }
  private reviewSource(
    source: PublishSource,
    expectedHead: string,
    options: { readonly behind: 'allowed' | 'refused' },
  ): Effect.Effect<ReviewReceipt, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      const grant = yield* studioResult(yield* attempt(() => this.access.reviewConnection()));
      const root = this.root;
      const workspace = root ? yield* Effect.promise(() => readGitWorkspace(root)) : undefined;
      if (root && workspace) {
        const localParent = gitWorkspaceBranch(workspace).head;
        const local = gitWorkspaceContext(root, grant);
        const run = gitWorkspaceRun({ ...source.git, authorization: grant.token });
        const remote = `https://github.com/${workspace.repository}.git`;
        yield* attempt(() => importWorkspaceHead(run, local, workspace, remote));
        return yield* pushReview(source, expectedHead, { ...grant, branch: workspace.branch }, { localParent, behind: options.behind });
      }
      return yield* pushReview(source, expectedHead, grant, { behind: options.behind });
    });
  }
  private commitSource(source: PublishSource, expectedHead: string): Effect.Effect<PublishReceipt, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      const grant = yield* studioResult(yield* attempt(() => this.access.publishConnection()));
      const root = this.root;
      const workspace = root ? yield* Effect.promise(() => readGitWorkspace(root)) : undefined;
      if (root && workspace) {
        return yield* attempt(() => publishGitWorkspace(root, source, grant, workspace));
      }
      return yield* pushPublish(source, expectedHead, grant);
    });
  }
}
