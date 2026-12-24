// Giving a folder or a link to the server that is running, over HTTP. The first launch uses this as well, once its
// server is ready, so the server has one way in.

import * as http from 'node:http';
import { HAND_OFF_ROUTE, type LaunchRequest } from '../bridge/launchProtocol.ts';

/** The server only has to take the request; opening the project comes after its answer. */
const HAND_OFF_MS_MAX = 5_000;

/** `silent`: nothing answered as our server does. It has gone, hangs, or its port now belongs to another program. */
export type HandOff = 'accepted' | 'silent';

export function handOff(origin: string, token: string, request: LaunchRequest): Promise<HandOff> {
  const body = JSON.stringify(request);
  return new Promise((resolve) => {
    const call = http.request(
      `${origin}${HAND_OFF_ROUTE}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        signal: AbortSignal.timeout(HAND_OFF_MS_MAX),
      },
      (response) => {
        response.resume();
        const status = response.statusCode ?? 0;
        resolve(status >= 200 && status < 300 ? 'accepted' : 'silent');
      },
    );
    call.once('error', () => resolve('silent'));
    call.end(body);
  });
}
