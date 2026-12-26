// The one role check every request passes before a handler runs. A request is
// allowed only when the check completes: a refusal throws RoleRefusal, and any
// other failure (a roles file that cannot be read, a garbled identity) is
// thrown on to the transport, so an error can never widen access.
import type { IncomingMessage } from 'node:http';
import type { RoleView } from '../../../vendor/webstudio/shared/properties/projectRoles';
import { assertEditorRequest, routeReadsBody } from './editorRoutes';
import { assertRouteAllowed, requestRole, routeRule } from './serverAccess';

/** Throws unless the sender of `request` may send it. `readBody` is read only when the decision needs it. */
export async function assertRequestAllowed(
  root: string,
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  pathname: string,
  readBody: () => Promise<string>,
): Promise<void> {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === undefined) {
    return;
  }
  const rule = routeRule(request.method, pathname);
  let role: RoleView;
  if (rule === undefined) {
    // A write with no rule of its own is still a write: a limited role's options apply to it too. A request that
    // carries no identity is left to the route, because there is nobody to resolve a role for.
    if (!carriesIdentity(request)) {
      return;
    }
    role = await requestRole(root, request);
  } else {
    role = await requestRole(root, request);
    assertRouteAllowed(role, rule, rule.kind === 'metadata' ? await readBody() : '');
  }
  assertEditorRequest(role, pathname, routeReadsBody(role, pathname) ? await readBody() : '');
}

// These are the two headers requestPerson.ts reads a person from. Only their absence means "no identity": one that is
// present and invalid goes on to requestPerson, which throws, so it is refused.
function carriesIdentity(request: Pick<IncomingMessage, 'headers'>): boolean {
  return ['x-studio-identity', 'x-studio-user'].some((name) => (request.headers[name] ?? '') !== '');
}
