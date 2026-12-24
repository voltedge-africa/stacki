// The app's safeFetch: production seams only (system DNS, Node's bundled certificate authorities, the real address),
// one shared admission queue per process. Desktop's services and the Studio server import this; nothing here
// accepts a seam (docs/safe-fetch.md).
//
// Whether a link may reach this computer is said once, by the program that starts: Desktop's services call
// `allowLoopbackReach` as they are made (electron/core/appServices.ts), under Electron and as the headless server
// alike; the Studio server never does, so there loopback stays refused.
import { assert } from '../../../shared/core/assert';
import { createSafeFetcher, type SafeFetch } from './safeFetcher';

export type { SafeFetch, SafeFetchRequestInput, SafeResponse } from './safeFetcher';
export { SAFE_FETCH_LIMITS } from './safeFetchLimits';

let production: SafeFetch | undefined;
let loopback: 'allowed' | 'refused' = 'refused';

/**
 * Lets `reach: 'public-or-loopback'` reach this computer (docs/safe-fetch.md). For a program that runs on the
 * person's own computer, called before its first fetch: the fetcher is made once and keeps what it was made with.
 */
export function allowLoopbackReach(): void {
  assert(production === undefined || loopback === 'allowed', 'allowLoopbackReach: said before the first fetch');
  loopback = 'allowed';
}

export const safeFetch: SafeFetch = (request) => {
  production ??= createSafeFetcher({ kind: 'production', loopback });
  return production(request);
};
