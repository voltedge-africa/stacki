import type { IncomingMessage, ServerResponse } from 'node:http';
import { readPackageScripts } from '../../../vendor/webstudio/electron/project/publishCustom';
import type { CustomPublishResult } from '../../../vendor/webstudio/shared/properties/publishDeployLink';
import { Effect } from 'effect';
import { answer, step, type PublishStepRejected } from './publishFailure';

// The script names a Custom host's deploy script is chosen from. Read-only, so it needs no publish permission of its
// own: saving the choice goes through the metadata route, which asks for it, and so does starting a publish.
export function customRoute(root: string, request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> {
  return answer(serveCustom(root, request, response, pathname));
}

const serveCustom = Effect.fnUntraced(function* (
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Effect.fn.Return<boolean, PublishStepRejected> {
  if (pathname !== '/studio/api/publish/custom') {
    return false;
  }
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' });
    response.end();
    return true;
  }
  const result: CustomPublishResult = {
    kind: 'ready',
    scripts: yield* step(() => readPackageScripts(root)),
    environments: [],
    links: { production: { kind: 'unsupported' }, destinations: {}, unsaved: { kind: 'unsupported' } },
  };
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(result));
  return true;
});
