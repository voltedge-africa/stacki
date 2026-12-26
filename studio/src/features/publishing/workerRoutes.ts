import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { ensureToolPath, setToolPathHome } from '../../../vendor/webstudio/electron/lib/nodeTools';
import { setUpWorkerHosting } from '../../../vendor/webstudio/electron/project/publishWorkerSetup';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';
import { parseWorkerSetupRequest } from '../../../vendor/webstudio/shared/properties/publishWorkerSetup';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

// Add Worker in Studio runs Desktop's setup on the server's copy of the site, so both hosts configure a site the same way.
export function workerRoute(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<boolean> {
  return answer(serveWorker(root, request, response, pathname, readBody));
}

const serveWorker = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/worker') {
    return false;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' });
    response.end();
    return true;
  }
  const input = yield* step(async () => {
    const body: unknown = JSON.parse(await readBody());
    return parseWorkerSetupRequest(body);
  });
  setToolPathHome(homedir());
  ensureToolPath();
  // Hosted Studio deploys through its connected GitHub build; visitors must not change how that build deploys.
  const result = process.env['GITHUB_REPOSITORY']
    ? { kind: 'failed', ...described('publish.studio.error.managedCredentials') }
    : yield* step(() => setUpWorkerHosting(root, input));
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
