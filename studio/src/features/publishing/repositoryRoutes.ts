import { homedir } from 'node:os';
import { setToolPathHome } from '../../../vendor/webstudio/electron/lib/nodeTools';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { publishingRepositories } from '../../../vendor/webstudio/electron/project/publishRepositories';
import { parseRepositoryRequest, parseRepositoryResult } from '../../../vendor/webstudio/shared/ipc/publishRepository';
import { parseGitHubRepository } from '../../../vendor/webstudio/shared/ipc/githubRepository';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

export function repositoryRoute(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<boolean> {
  return answer(serveRepository(root, request, response, pathname, readBody));
}

const serveRepository = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/repository') {
    return false;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' });
    response.end();
    return true;
  }
  setToolPathHome(homedir());
  const action = yield* step(async () => {
    const input: unknown = JSON.parse(await readBody());
    return parseRepositoryRequest(input);
  });
  const managed = process.env['GITHUB_REPOSITORY'];
  const result = managed ? yield* step(() => managedRepository(managed, action.action)) : yield* step(() => publishingRepositories(root, action));
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
function managedRepository(repository: string, action: string) {
  const connected = parseGitHubRepository(repository);
  if (action !== 'list') {
    const problem = described('publish.repositories.managedLinked');
    return { ok: false, error: problem.message, errorRef: problem.messageRef };
  }
  const notice = described('publish.repositories.managedNotice');
  return parseRepositoryResult({
    ok: true,
    value: {
      connected,
      repositories: [connected],
      mode: 'managed',
      organizations: [],
      organizationAccess: 'available',
      revision: createHash('sha256').update(connected).digest('hex'),
      notice: notice.message,
      noticeRef: notice.messageRef,
    },
  });
}
