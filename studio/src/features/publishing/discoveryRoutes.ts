import { homedir } from 'node:os';
import { setToolPathHome } from '../../../vendor/webstudio/electron/lib/nodeTools';
import { parseGitHubRepository } from '../../../vendor/webstudio/shared/ipc/githubRepository';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { discoverPublishing } from '../../../vendor/webstudio/electron/project/publishDiscovery';
import { parseDiscoveryRequest } from '../../../vendor/webstudio/shared/properties/publishDiscovery';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

export function discoveryRoute(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<boolean> {
  return answer(serveDiscovery(root, request, response, pathname, readBody));
}

const serveDiscovery = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/discover') {
    return false;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' });
    response.end();
    return true;
  }
  setToolPathHome(homedir());
  const input = yield* step(async () => {
    const body: unknown = JSON.parse(await readBody());
    return parseDiscoveryRequest(body);
  });
  const managed = process.env['GITHUB_REPOSITORY'];
  const owner = managed ? (yield* step(() => parseGitHubRepository(managed))).split('/')[0] : undefined;
  const result =
    input.provider === 'github' && owner
      ? { kind: 'ready', accounts: [{ id: owner, name: owner }], projects: [] }
      : yield* step(() => discoverPublishing(root, input));
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
