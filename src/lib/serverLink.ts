// Whether the page reaches its server, and asking for it again now: what the "connection lost" notice shows and does
// (src/ui/ConnectionNotice.tsx). The transport says it (src/ipc/transport/socketTransport.ts). In Electron's window
// there is no such link: nothing is said, and it reads as open.
//
// A server that comes back may be another launch: it kept this page's session and nothing else. The transport says
// that too (`noteServerRestart`), and whoever holds something the server must hold with it (the open project) opens
// it there again (`onServerRestart`), so the page goes on without starting over.

export type ServerLink = 'open' | 'lost';

let link: ServerLink = 'open';
let retry: () => void = () => undefined;
const listeners = new Set<() => void>();

/** Says how to ask for the server at once instead of at the next try. Called once, by the transport. */
export function retryServerLinkWith(ask: () => void): void {
  retry = ask;
}

export function setServerLink(next: ServerLink): void {
  if (next === link) {
    return;
  }
  link = next;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function serverLink(): ServerLink {
  return link;
}

export function onServerLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function retryServerLink(): void {
  retry();
}

const restartListeners = new Set<() => void>();

/** Called when this page's connection is taken by another launch of the server than the one it had. */
export function onServerRestart(listener: () => void): () => void {
  restartListeners.add(listener);
  return () => {
    restartListeners.delete(listener);
  };
}

/** The transport's word that the server is another launch. */
export function noteServerRestart(): void {
  for (const listener of [...restartListeners]) {
    listener();
  }
}
