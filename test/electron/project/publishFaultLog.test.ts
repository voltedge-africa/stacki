// Goal: what the log keeps of a publish's unexpected fault holds nothing of its message past the first line, and its
// stack frames all the same.
// Method: the real `faultForLog` on errors made here.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { faultForLog } from '#dist/electron/project/publishFaultLog.js';

test('a line of the message that reads like a stack frame is not logged', () => {
  const logged = faultForLog(new Error('Command failed\n    at deploy --key hunter2\n at once: hunter3'));
  assert.ok(!logged.includes('hunter'), logged);
  const [first, ...frames] = logged.split('\n');
  assert.equal(first, 'Error: Command failed');
  assert.ok(frames.length > 0, 'the real frames are kept');
});

test('a message changed after the stack was taken leaves no frames to mistake', () => {
  const error = new Error('first\n    at secret hunter2');
  assert.ok(error.stack !== undefined);
  error.message = 'second';
  assert.equal(faultForLog(error), 'Error: second');
});
