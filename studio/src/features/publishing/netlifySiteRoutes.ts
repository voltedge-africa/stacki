import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { ensureToolPath, setToolPathHome } from '../../../vendor/webstudio/electron/lib/nodeTools';
import { createNetlifySite } from '../../../vendor/webstudio/electron/project/publishNetlify';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';
import { parseNetlifySiteRequest } from '../../../vendor/webstudio/shared/properties/publishNetlify';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

// Add site in Studio runs Desktop's request on the server, with the server's Netlify sign-in.
export function netlifySiteRoute(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<boolean> {
  return answer(serveNetlifySite(root, request, response, pathname, readBody));
}

const serveNetlifySite = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/netlify-site') {
    return false;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' });
    response.end();
    return true;
  }
  const input = yield* step(async () => {
    const body: unknown = JSON.parse(await readBody());
    return parseNetlifySiteRequest(body);
  });
  setToolPathHome(homedir());
  ensureToolPath();
  // Hosted Studio publishes with the server's credentials; visitors must never create sites in that account.
  const result = process.env['GITHUB_REPOSITORY']
    ? { kind: 'failed', ...described('publish.studio.error.managedCredentials') }
    : yield* step(() => createNetlifySite(root, input));
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
