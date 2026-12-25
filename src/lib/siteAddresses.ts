// The previewed site's own address, for a page that frames it through the server's preview proxy.
//
// In a browser the canvas cannot frame the dev server directly, so the server frames it at an address of the proxy's
// and swaps that for the real one in everything it sends (electron/http/previewProxy.ts). Nearly every use of the
// address wants exactly that. A person reading, copying or opening the address wants the site's own, which is the one
// their other browser, their phone and their terminal know. The server says which is which (`sites`,
// shared/ipc/wireProtocol.ts), the transport hands it here, and the address bar reads it.
//
// In Electron's window, and in Studio, the canvas frames the site itself: nothing is told here and every address is
// its own.
import type { SiteAddresses } from '../../shared/ipc/wireProtocol';

let sites: SiteAddresses = [];
const listeners = new Set<() => void>();

export function setSiteAddresses(told: SiteAddresses): void {
  sites = told;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** The sites known now: the same array until the server tells new ones, so a component can watch it. */
export function siteAddresses(): SiteAddresses {
  return sites;
}

export function onSiteAddresses(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `address` as the site's own server answers it; any other address as it is. */
export function ownSiteAddress(address: string): string {
  return moved(address, (site) => [site.framed, site.own]);
}

/** `address` as the canvas frames it: what a person typed or pasted from another browser is the site's own. */
export function framedSiteAddress(address: string): string {
  return moved(address, (site) => [site.own, site.framed]);
}

function moved(address: string, pair: (site: SiteAddresses[number]) => readonly [from: string, to: string]): string {
  for (const site of sites) {
    const [from, to] = pair(site);
    // The origin whole: `http://127.0.0.1:4321` does not name `http://127.0.0.1:43210`.
    if (address === from || address.startsWith(`${from}/`) || address.startsWith(`${from}?`) || address.startsWith(`${from}#`)) {
      return to + address.slice(from.length);
    }
  }
  return address;
}
