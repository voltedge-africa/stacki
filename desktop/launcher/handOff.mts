// Giving a folder or a link to the server that is running, over HTTP. The first launch uses this as well, once its
// server is ready, so the server has one way in.
//
// Whether that server hangs is decided by evidence of life, not by how long the answer takes: it says "received,
// working" (102 Processing) the moment a request with the right token arrives, before it does anything with it. Only a
// server that says nothing at all in time is taken to hang, and is replaced.

import * as http from 'node:http';
import { HAND_OFF_ROUTE, type LaunchRequest } from '../bridge/launchProtocol.ts';

/** How long a server has to say anything at all. */
export const HAND_OFF_SILENCE_MS_MAX = 5_000;
/** How long the launcher stays for the answer of a server that has said it is working: the server has the request. */
export const HAND_OFF_ANSWER_MS_MAX = 60_000;

/** `silent`: nothing answered as our server does. It has gone, hangs, or its port now belongs to another program. */
export type HandOff = 'accepted' | 'silent';

export interface HandOffClock {
  /** Runs `due` after `delayMs`; the returned call takes it back. */
  readonly after: (delayMs: number, due: () => void) => () => void;
}

const WALL_CLOCK: HandOffClock = {
  after: (delayMs, due) => {
    const timer = setTimeout(due, delayMs);
    return () => clearTimeout(timer);
  },
};

export function handOff(origin: string, token: string, request: LaunchRequest, clock: HandOffClock = WALL_CLOCK): Promise<HandOff> {
  const body = JSON.stringify(request);
  return new Promise((resolve) => {
    let takeBack = (): void => undefined;
    const answer = (result: HandOff): void => {
      takeBack();
      resolve(result);
    };
    const call = http.request(
      `${origin}${HAND_OFF_ROUTE}`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      (response) => {
        response.resume();
        const status = response.statusCode ?? 0;
        answer(status >= 200 && status < 300 ? 'accepted' : 'silent');
      },
    );
    const giveUp = (result: HandOff): void => {
      answer(result);
      call.destroy();
    };
    takeBack = clock.after(HAND_OFF_SILENCE_MS_MAX, () => giveUp('silent'));
    call.once('information', () => {
      takeBack();
      // Alive, and it has the request: however long it takes, this is not a server to replace.
      takeBack = clock.after(HAND_OFF_ANSWER_MS_MAX, () => giveUp('accepted'));
    });
    // A connection that breaks, after the word too, is a server that has gone.
    call.once('error', () => answer('silent'));
    call.end(body);
  });
}
