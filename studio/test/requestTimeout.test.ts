// Goal: a Studio request stops at the caller's signal or at its own time limit, whichever
// comes first; passing a signal does not remove the limit.
// Method: fetch waits for its signal, and the time limit is a signal the test fires itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from '../src/features/project/projectClient';

for (const stoppedBy of ['caller', 'time limit'] as const) {
  test(`a request with a signal is stopped by the ${stoppedBy}`, async (context) => {
    const limit = new AbortController();
    const caller = new AbortController();
    context.mock.method(AbortSignal, 'timeout', () => limit.signal);
    context.mock.method(
      globalThis,
      'fetch',
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason));
        }),
    );
    const reading = request('/studio/api/project', { signal: caller.signal });
    const reason = new Error(stoppedBy);
    (stoppedBy === 'caller' ? caller : limit).abort(reason);
    await assert.rejects(reading, reason);
  });
}
