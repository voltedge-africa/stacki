// Goal: work done ahead of time waits for a real quiet moment on an engine without `requestIdleCallback` (WebKit, the
// system webview), can be cancelled while it waits, and never runs back to back: the queue runs one piece at a time,
// each after an idle moment of its own, skips cancelled work, and survives work that fails.
// Method: the module, bundled through the renderer's bundler (test/helpers/rendererModule.ts), in Node, which has no idle
// callbacks either, so the fallback is what runs. The queue's test gives it idle callbacks fired by hand. Every wait is
// for an event the module causes; "not yet" is checked by what has happened before a later event, never by a pause.
import assert from 'node:assert/strict';
import { onTestFinished, test } from 'vite-plus/test';
import type * as IdleWorkModule from '../../../src/lib/idleWork.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isIdleWork(value: unknown): value is typeof IdleWorkModule {
  return typeof value === 'object' && value !== null && 'whenIdle' in value && 'queueIdleWork' in value;
}
const loaded = loadRenderer('src/lib/idleWork.ts');
assert.ok(isIdleWork(loaded), 'idleWork exports what this test calls');
const { whenIdle, queueIdleWork } = loaded;

/** Idle callbacks the test fires itself, for as long as the test runs. */
function handIdleCallbacks(): { readonly waiting: (() => void)[]; readonly fire: () => void } {
  const waiting: (() => void)[] = [];
  Object.assign(globalThis, {
    requestIdleCallback: (task: () => void) => waiting.push(task),
    cancelIdleCallback: (handle: number) => {
      waiting[handle - 1] = () => undefined;
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, 'requestIdleCallback');
    Reflect.deleteProperty(globalThis, 'cancelIdleCallback');
  });
  let fired = 0;
  return {
    waiting,
    fire: () => {
      const task = waiting[fired];
      assert.ok(task !== undefined, 'something waits for an idle moment');
      fired += 1;
      task();
    },
  };
}

/** Lets every promise already settled run its handlers. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('without idle callbacks, a task waits past the work already due, not just past this one', async () => {
  assert.equal(typeof requestIdleCallback, 'undefined');
  const order: string[] = [];
  await new Promise<void>((resolve) => {
    whenIdle(() => {
      order.push('idle');
      resolve();
    });
    setTimeout(() => order.push('due'), 0);
    setTimeout(() => order.push('due soon'), 50);
  });
  assert.deepEqual(order, ['due', 'due soon', 'idle']);
});

test('without idle callbacks, a cancelled task never runs', async () => {
  const order: string[] = [];
  const cancel = whenIdle(() => order.push('cancelled'));
  cancel();
  await new Promise<void>((resolve) => {
    whenIdle(resolve);
  });
  assert.deepEqual(order, []);
});

test('queued work runs one at a time, each after an idle moment of its own', async () => {
  const idle = handIdleCallbacks();
  const order: string[] = [];
  let endFirst: () => void = () => undefined;
  queueIdleWork(
    () =>
      new Promise((resolve) => {
        order.push('first');
        endFirst = resolve;
      }),
  );
  queueIdleWork(async () => {
    order.push('second');
  });
  await settled();
  assert.equal(idle.waiting.length, 1, 'only the first piece waits');
  idle.fire();
  await settled();
  assert.deepEqual(order, ['first']);
  assert.equal(idle.waiting.length, 1, 'the second does not even wait while the first is unfinished');
  endFirst();
  await settled();
  assert.deepEqual(order, ['first'], 'finishing the first does not start the second');
  idle.fire();
  await settled();
  assert.deepEqual(order, ['first', 'second']);
});

test('cancelled work is skipped and failed work does not stop the queue', async () => {
  const idle = handIdleCallbacks();
  const order: string[] = [];
  const cancelWaiting = queueIdleWork(async () => {
    order.push('cancelled while waiting');
  });
  const cancelQueued = queueIdleWork(async () => {
    order.push('cancelled in the queue');
  });
  queueIdleWork(async () => {
    order.push('failed');
    throw new Error('expected by this test');
  });
  queueIdleWork(async () => {
    order.push('last');
  });
  await settled();
  cancelQueued();
  cancelWaiting();
  await settled();
  assert.equal(idle.waiting.length, 2, 'the third piece took the turn at once');
  idle.fire();
  idle.fire();
  await settled();
  idle.fire();
  await settled();
  assert.deepEqual(order, ['failed', 'last']);
});
