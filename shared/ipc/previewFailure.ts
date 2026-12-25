// Failed frame navigations must identify a bounded local preview URL before
// crossing into the renderer. Hashes only select editor mode, not a different page.
//
// "Local" is the server's own computer. In the server that is a loopback address. In a page it is also the name the
// page itself was opened by: a server that other computers open frames each site at that name, on a port of its own
// (electron/http/previewProxy.ts), under the scheme the page has. Nothing else is a preview of ours.
import { pathText } from '../core/boundary';

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

export function parsePreviewFailure(input: unknown): string {
  const address = new URL(pathText(input));
  const page = pageAddress();
  const onPageHost = page !== undefined && address.hostname === page.hostname && address.protocol === page.protocol;
  if (!onPageHost) {
    if (address.protocol !== 'http:') {
      throw new Error('Preview failure must use local HTTP');
    }
    if (!LOOPBACK_NAMES.includes(address.hostname)) {
      throw new Error('Preview failure must identify a loopback host');
    }
  }
  if (address.username || address.password) {
    throw new Error('Preview failure must not contain credentials');
  }
  address.hash = '';
  return address.href;
}

/** The address of the page this runs in, when it runs in one that was opened over http or https; undefined in the server. */
function pageAddress(): { readonly hostname: string; readonly protocol: string } | undefined {
  const location: unknown = Reflect.get(globalThis, 'location');
  if (typeof location !== 'object' || location === null) {
    return undefined;
  }
  const hostname: unknown = Reflect.get(location, 'hostname');
  const protocol: unknown = Reflect.get(location, 'protocol');
  if (typeof hostname !== 'string' || hostname === '' || (protocol !== 'http:' && protocol !== 'https:')) {
    return undefined;
  }
  return { hostname, protocol };
}
