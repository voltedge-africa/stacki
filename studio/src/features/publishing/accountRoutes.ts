import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { setToolPathHome } from '../../../vendor/stacki/electron/lib/nodeTools';
import { PublishingAccount } from '../../../vendor/stacki/electron/project/publishAccount';
import { parseAccountRequest } from '../../../vendor/stacki/shared/ipc/publishAccount';
import { described } from '../../../vendor/stacki/shared/properties/i18n/messageRef';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

const account = new PublishingAccount();

export function accountRoute(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<boolean> {
  return answer(serveAccount(root, request, response, pathname, readBody));
}

const serveAccount = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  readBody: () => Promise<string>,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/account') {
    return false;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' });
    response.end();
    return true;
  }
  const input = yield* step(async () => {
    const body: unknown = JSON.parse(await readBody());
    return parseAccountRequest(body);
  });
  setToolPathHome(homedir());
  // Hosted Studio owns its publishing credentials; visitors must never replace server logins.
  const result = process.env['GITHUB_REPOSITORY'] ? { kind: 'failed', ...described('publish.studio.error.managedCredentials') } : account.request(root, input);
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
