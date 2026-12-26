import { gitWorkspaceBusy, gitWorkspaceNeedsRecovery } from '../history/gitWorkspaceLease';
import { parsePublishTarget } from '../../../vendor/webstudio/shared/properties/publishConfig';
import { GITHUB_PROVIDER_ID, identityProvider } from '../../../vendor/webstudio/shared/properties/memberIdentity';
import { requestPerson } from '../auth/requestPerson';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Publisher } from './publish';
import { requestRole } from '../roles/serverAccess';
import { publishAction } from '../../../vendor/webstudio/shared/properties/projectRoles';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

export function publishRoute(publisher: Publisher, request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> {
  return answer(servePublish(publisher, request, response, pathname));
}

const servePublish = Effect.fnUntraced(function* (
  publisher: Publisher,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish') {
    return false;
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.writeHead(405, { Allow: 'GET, POST' });
    response.end();
    return true;
  }
  const target = yield* step(() => parsePublishTarget(new URL(request.url ?? '/', 'http://studio').searchParams.get('target') ?? 'all'));
  // The role decides, not the browser: one that may only send for review always does (serverAccess.ts admitted it).
  const state =
    request.method === 'POST'
      ? yield* step(async () => publisher.start(target, publishEditor(request), publishAction(await requestRole(publisher.root, request))))
      : publisher.state;
  response.statusCode = state.kind === 'building' ? 202 : 200;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(
    JSON.stringify({
      ...state,
      gitBusy: gitWorkspaceBusy(publisher.root) && !gitWorkspaceNeedsRecovery(publisher.root),
    }),
  );
  return true;
});

// The Worker names the person in `x-studio-identity` (trusted only with the container token); only a person who is not a
// GitHub person is named in the commit, and a request without a valid identity (a local Studio) names nobody.
function publishEditor(request: IncomingMessage): string | undefined {
  if (!process.env['STUDIO_CONTAINER_TOKEN']) {
    return undefined;
  }
  try {
    const person = requestPerson(request);
    return identityProvider(person.identity) === GITHUB_PROVIDER_ID ? undefined : person.identity;
  } catch {
    return undefined;
  }
}
