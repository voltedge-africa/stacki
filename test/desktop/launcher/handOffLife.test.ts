// Goal: a running server is taken to hang only when it says nothing at all; one that has said it is working is kept,
// however long it takes to answer.
// Method: `handOff` against a local server whose words the test says when it chooses, on a clock the test moves.

import assert from 'node:assert/strict';
import * as http from 'node:http';
import { test, type TestContext } from 'vite-plus/test';
import { HAND_OFF_ANSWER_MS_MAX, HAND_OFF_SILENCE_MS_MAX, handOff, type HandOffClock } from '../../../desktop/launcher/handOff.mts';
import { waitFor } from '../../helpers/waitFor.mts';

interface Timer {
  readonly atMs: number;
  readonly due: () => void;
}

function fakeClock(): HandOffClock & { readonly advance: (byMs: number) => void; readonly waiting: () => readonly number[] } {
  let nowMs = 0;
  const timers = new Set<Timer>();
  return {
    after: (delayMs, due) => {
      const timer = { atMs: nowMs + delayMs, due };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    advance: (byMs) => {
      nowMs += byMs;
      for (const timer of [...timers]) {
        if (timer.atMs <= nowMs) {
          timers.delete(timer);
          timer.due();
        }
      }
    },
    waiting: () => [...timers].map((timer) => timer.atMs - nowMs),
  };
}

async function running(context: TestContext) {
  const asked: http.ServerResponse[] = [];
  const server = http.createServer((_request, response) => asked.push(response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const clock = fakeClock();
  const result = handOff(`http://127.0.0.1:${String(address.port)}`, 'token', { kind: 'focus' }, clock);
  await waitFor({ what: 'the server to be asked', read: () => asked.length, until: (count) => count === 1 });
  const response = asked[0];
  assert.ok(response);
  return { response, clock, result };
}

/** Says "working", and returns once the launcher has heard it: its deadline is then the long one. */
async function acknowledge(response: http.ServerResponse, clock: ReturnType<typeof fakeClock>): Promise<void> {
  response.writeProcessing();
  await waitFor({ what: 'the word to arrive', read: () => clock.waiting()[0], until: (leftMs) => leftMs === HAND_OFF_ANSWER_MS_MAX });
}

test('a server that says nothing is taken to hang, and not before its time', async (context) => {
  const { clock, result } = await running(context);
  clock.advance(HAND_OFF_SILENCE_MS_MAX - 1);
  assert.equal(clock.waiting().length, 1, 'still waiting');
  clock.advance(1);
  assert.equal(await result, 'silent');
});

test('a server that has said it is working is kept long after the silence bound', async (context) => {
  const { response, clock, result } = await running(context);
  await acknowledge(response, clock);
  clock.advance(HAND_OFF_SILENCE_MS_MAX * 3);
  response.writeHead(204).end();
  assert.equal(await result, 'accepted');
  assert.deepEqual(clock.waiting(), [], 'nothing left to fire');
});

test('one that acknowledged and never answers still has the request', async (context) => {
  const { response, clock, result } = await running(context);
  await acknowledge(response, clock);
  clock.advance(HAND_OFF_ANSWER_MS_MAX);
  assert.equal(await result, 'accepted');
});

test('one that goes away after acknowledging has gone', async (context) => {
  const { response, clock, result } = await running(context);
  await acknowledge(response, clock);
  response.destroy();
  assert.equal(await result, 'silent');
});
