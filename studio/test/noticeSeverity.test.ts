// Goal: a failure is shown as an error (which carries Copy and stays up) and news as news; and a sync failure that stays is said
// once by the background check but again after the person presses a button. Method: the pure severity rule and repeat gate.
import assert from 'node:assert/strict';
import test from 'node:test';
import { noticeKind } from '../src/features/notifications/useNotifications';
import { ActionableNotice } from '../src/features/notifications/notice';
import { RepeatFailure } from '../src/features/github/repeatFailure';

void test('a wrapped failure is an error; plain text and an offer are information', () => {
  assert.equal(noticeKind(new Error('Could not save')), 'error');
  assert.equal(noticeKind('Saved'), 'info');
  assert.equal(noticeKind(new ActionableNotice('Sign in to continue', {})), 'info');
});

void test('a repeated sync failure is quiet until a new action or a success', () => {
  const repeat = new RepeatFailure();
  assert.equal(repeat.isNews('GitHub is unreachable'), true);
  assert.equal(repeat.isNews('GitHub is unreachable'), false);
  repeat.reset();
  assert.equal(repeat.isNews('GitHub is unreachable'), true);
  assert.equal(repeat.isNews('The push was rejected'), true);
});
