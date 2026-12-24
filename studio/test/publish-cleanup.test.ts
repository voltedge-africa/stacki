// Goal: a cleanup after a publishing step answers for itself when it fails, and never hides an assertion from the step.
// Method: the real `thenCleanUp` on steps and cleanups made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Effect } from 'effect';
import { studioRefused, thenCleanUp, toResult } from '../src/features/publishing/publishFailure';

const refused = (code: string) => studioRefused({ code, message: code });

test('a cleanup that fails is the answer over a step that succeeded or was refused', async () => {
  for (const work of [Effect.succeed('done'), refused('work')]) {
    const result = await toResult(thenCleanUp(work, refused('cleanup')));
    assert.equal(result.ok ? 'ok' : result.error.code, 'cleanup');
  }
  assert.deepEqual(await toResult(thenCleanUp(Effect.succeed('done'), Effect.void)), { ok: true, value: 'done' });
});

test('an assertion in the step wins over a cleanup that fails, and the cleanup still runs', async () => {
  let cleaned = false;
  const work = Effect.sync((): string => assert.fail('the step is broken'));
  const cleanup = Effect.suspend(() => {
    cleaned = true;
    return refused('cleanup');
  });
  await assert.rejects(toResult(thenCleanUp(work, cleanup)), /the step is broken/);
  assert.equal(cleaned, true);
});
