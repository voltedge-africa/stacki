// Goal: a history of one file edited over and over holds each version of it once. A state that says what the last one of
// its path said is that same object; a different one, another path's, a folder or an absent file is kept as it came.
// Method: the module, bundled through the renderer's bundler, given states built apart from each other as IPC gives them.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type { AppFileState } from '../../../shared/properties/appFiles.ts';
import type * as SharingModule from '../../../src/features/apps/fileStateSharing.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

const loaded = loadRenderer('src/features/apps/fileStateSharing.ts');
const isSharing = (value: unknown): value is typeof SharingModule => typeof value === 'object' && value !== null && 'createFileStateSharing' in value;
assert.ok(isSharing(loaded));
const { createFileStateSharing } = loaded;

const file = (path: string, words: string): AppFileState => ({ path, kind: 'file', base64: Buffer.from(words).toString('base64') });

test('the version between two steps is one object, and nothing else changes', () => {
  const shared = createFileStateSharing();
  shared([file('data.json', 'one')]);
  const [afterFirst] = shared([file('data.json', 'two')]);
  const [beforeSecond] = shared([file('data.json', 'two')]);
  const [afterSecond] = shared([file('data.json', 'three')]);
  assert.equal(beforeSecond, afterFirst, 'the same words are the same object');
  assert.notEqual(afterSecond, beforeSecond);
  assert.deepEqual(afterSecond, file('data.json', 'three'));
});

test('states are answered in order, each as it was given', () => {
  const shared = createFileStateSharing();
  const states: readonly AppFileState[] = [file('a', 'same'), file('b', 'same'), { path: 'c', kind: 'absent' }, { path: 'd', kind: 'directory' }];
  const answered = shared(states);
  assert.deepEqual(answered, states);
  assert.notEqual(answered[0], answered[1], 'two files with the same words are two files');
  assert.deepEqual(shared([{ path: 'a', kind: 'absent' }]), [{ path: 'a', kind: 'absent' }]);
});
