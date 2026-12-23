import type { IncomingMessage } from 'node:http';
import { BlockList, isIPv6 } from 'node:net';

// Who may reach a Studio that runs on a person's own machine. It has no sign-in, and whoever reaches it can change
// source that this machine then runs, so every answer here is a list of what is allowed, never of what is refused.
// A hosted Studio does not use this: its Worker signs people in and holds the container token.

export const LOCAL_HOSTS = ['127.0.0.1', '0.0.0.0'] as const;
export type LocalHost = (typeof LOCAL_HOSTS)[number];

export interface LocalAccess {
  /** The address Studio listens on. */
  readonly host: LocalHost;
  /** The addresses besides localhost that a browser may open it by, as `URL.origin` writes them. */
  readonly origins: readonly string[];
}

// One machine has a handful of names; more is a mistake in the setting.
const ORIGINS_MAX = 16;

/** Reads `STUDIO_HOST` and `STUDIO_ALLOWED_ORIGINS` (separated by commas). Unset: this machine only. */
export function parseLocalAccess(environment: Readonly<Record<string, string | undefined>>): LocalAccess {
  const requested = environment['STUDIO_HOST'] ?? '127.0.0.1';
  const host = LOCAL_HOSTS.find((item) => item === requested);
  if (host === undefined) {
    throw new Error(`STUDIO_HOST must be one of ${LOCAL_HOSTS.join(', ')}`);
  }
  const entries = (environment['STUDIO_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  if (entries.length > ORIGINS_MAX) {
    throw new Error(`STUDIO_ALLOWED_ORIGINS takes at most ${ORIGINS_MAX} addresses`);
  }
  return { host, origins: entries.map(parseOrigin) };
}

function parseOrigin(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  // Comparing with the origin refuses a path, a query and credentials, which would be dropped without a word.
  if (url === undefined || !/^https?:$/.test(url.protocol) || url.origin !== value.replace(/\/$/, '')) {
    throw new Error(`STUDIO_ALLOWED_ORIGINS: expected an address like https://machine.example.ts.net, got ${JSON.stringify(value)}`);
  }
  return url.origin;
}

/** The origin a browser opened this request at, or undefined when Studio does not answer to that address. */
export function requestOrigin(request: Pick<IncomingMessage, 'headers'>, port: number, origins: readonly string[]): string | undefined {
  const host = request.headers.host;
  const local = [`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://[::1]:${port}`];
  return [...local, ...origins].find((origin) => new URL(origin).host === host);
}

/** Whether a request names an allowed address and, when a page sent it, comes from that same address. */
export function localRequestAllowed(request: Pick<IncomingMessage, 'headers'>, port: number, origins: readonly string[]): boolean {
  const opened = requestOrigin(request, port, origins);
  if (opened === undefined) {
    return false;
  }
  const sender = request.headers.origin;
  return !sender || sender === opened;
}

// This machine, and the two ranges Tailscale gives its devices. Tailscale's own firewall drops packets that claim one
// of those addresses but arrive on another interface. The Host header cannot stand in for this: any client can write it.
const trusted = new BlockList();
trusted.addSubnet('127.0.0.0', 8, 'ipv4');
trusted.addAddress('::1', 'ipv6');
trusted.addSubnet('100.64.0.0', 10, 'ipv4');
trusted.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/** Whether a connection comes from this machine or from a device on the person's tailnet. */
export function trustedPeer(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  return trusted.check(address, isIPv6(address) ? 'ipv6' : 'ipv4');
}
