// i18n-ignore-file: server-side diagnostics the Studio server returns as received text; the server has no language provider and the browser shows them as the failure detail (docs/i18n-playbook.md section 3, text from a server).
import { readGitWorkspace } from '../history/gitWorkspaceStorage';
import { gitWorkspaceAvailability } from '../history/gitWorkspaceAvailability';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NativeRepository } from '../github/nativeRepository';
import type { PublishAvailability } from '../../../vendor/webstudio/shared/properties/publishState';
import { deploysFromWebstudio, parsePublishSource } from '../../../vendor/webstudio/shared/properties/publishConfig';
import { readMetadataSource } from '../settings/projectMetadata';
import { Effect } from 'effect';
import { publishedStatusTree, deployedStatusRevision, type PublishedStatusTree } from './publishStatusRemote';
import { PublishStatusSource } from './publishStatusSource';
import { answer, published, step, type PublishStepRejected } from './publishFailure';

interface StatusOptions {
  readonly endpoint?: string;
  readonly transport?: typeof fetch;
}

export function availabilityRoutes(root: string, repository: Pick<NativeRepository, 'historyConnection'> | undefined, options: StatusOptions = {}) {
  const source = new PublishStatusSource(root);
  let pending: Promise<PublishAvailability> | undefined;
  let cached: { readonly at: number; readonly value: PublishAvailability } | undefined;
  const read = async () => {
    if (cached && Date.now() - cached.at < 2000) {
      return cached.value;
    }
    if (pending) {
      return pending;
    }
    pending = answer(readAvailability(root, source, repository, options));
    try {
      const value = await pending;
      cached = { at: Date.now(), value };
      return value;
    } finally {
      pending = undefined;
    }
  };
  return async (request: IncomingMessage, response: ServerResponse, pathname: string) => {
    if (pathname !== '/studio/api/publish/availability') {
      return false;
    }
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' });
      response.end(JSON.stringify({ error: 'Publishing status is read-only.' }));
      return true;
    }
    try {
      response.end(JSON.stringify(await read()));
    } catch {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: 'Could not check publishing status. Please retry.' }));
    }
    return true;
  };
}

const readAvailability = Effect.fnUntraced(function* (
  root: string,
  source: PublishStatusSource,
  repository: Pick<NativeRepository, 'historyConnection'> | undefined,
  options: StatusOptions,
): Effect.fn.Return<PublishAvailability, PublishStepRejected> {
  if (!repository) {
    return { github: 'unknown', hosting: 'unconfigured' };
  }
  const connection = yield* step(async () => published(await repository.historyConnection()));
  const workspace = yield* step(() => readGitWorkspace(root));
  const unpublished = workspace && !workspace.remote.some((entry) => entry.name === workspace.branch);
  const remote: PublishedStatusTree = unpublished ? { sha: '', files: new Map() } : yield* publishedStatusTree(connection, options.transport);
  // Inspect persisted source only; status must never write drafts, Git objects, or deployment data.
  const pending = workspace
    ? yield* step(() => gitWorkspaceAvailability(root, source, connection, workspace))
    : { changed: yield* step(() => source.differs(remote.files)), commits: undefined };
  const changed = pending.changed;
  const config = yield* step(async () => parsePublishSource((await readMetadataSource(root, 'publish')).source));
  const endpoint = options.endpoint ?? process.env['STUDIO_DEPLOYMENT_URL'];
  const hosting = endpoint
    ? yield* deployedStatusRevision(endpoint, options.transport).pipe(
        Effect.map((sha) => (!changed && sha === remote.sha ? ('current' as const) : ('pending' as const))),
        Effect.orElseSucceed(() => 'unknown' as const),
      )
    : !deploysFromWebstudio(config)
      ? ('unconfigured' as const)
      : ('unknown' as const);
  return {
    github: changed ? 'pending' : 'current',
    hosting,
    // Include existing local commits; publishing adds a commit only for an uncommitted draft.
    githubPush: {
      commits: pending.commits ?? (changed ? 1 : 0),
      repositoryUrl: `https://github.com/${connection.repository}`,
    },
  };
});
