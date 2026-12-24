// The loop's head: one Code field, renames carried into the loop.
//
//   node test/renderer/props/loopSource.test.js
//
// A loop used to be edited through four fields — Data, Item name, Index name
// and Code — each restating part of one line. What the loop goes over is now
// chosen in the list settings above (LoopSettings.tsx), so the head is one
// Code field: `campusPastors.map((pastor) => (`. The separate Item name field
// was the one place a rename carried into the bindings inside the loop, so the
// Code field has to do it instead: renaming the item there renames every
// `pastor.…` inside, and editing anything else renames nothing.
//
// The head parser is checked first, then the renames a new head makes.

const assert = require('node:assert/strict');
const { parseMapHead, headRenames } = require('../../helpers/rendererModule')('src/features/props/propNodeEditors.tsx');

// Reading a head.
assert.deepEqual(parseMapHead('posts.map((post, index) => ('), { data: 'posts', item: 'post', index: 'index' });
assert.deepEqual(parseMapHead('posts.filter(p => p.live).map(post => ('), { data: 'posts.filter(p => p.live)', item: 'post', index: '' });
assert.deepEqual(parseMapHead('posts.map(({title}) => ('), { data: 'posts', item: undefined, index: '' }, 'a flat destructured item splits, with no item name');
assert.equal(parseMapHead('posts.map(({title: {text}}) => ('), undefined, 'a nested pattern is code');
assert.equal(parseMapHead(''), undefined);
// No size limit: a head longer than the old cap is read like any other, its list expression whole.
const longList = 'x'.repeat(1_000_001);
assert.deepEqual(parseMapHead(`${longList}.map(post => (`), { data: longList, item: 'post', index: '' });

// Renames a new head carries into the loop.
assert.deepEqual(headRenames('campusPastors.map((pastor) => (', 'campusPastors.map((leader) => ('), [{ from: 'pastor', to: 'leader' }]);
assert.deepEqual(headRenames('posts.map((post, i) => (', 'posts.map((entry, index) => ('), [
  { from: 'post', to: 'entry' },
  { from: 'i', to: 'index' },
]);
assert.deepEqual(headRenames('posts.map((post) => (', 'posts.slice(0, 3).map((post) => ('), [], 'changing the list renames nothing');
assert.deepEqual(headRenames('posts.map((post) => (', 'posts.map((post, index) => ('), [], 'adding an index renames nothing');
assert.deepEqual(headRenames('posts.map((post, index) => (', 'posts.map((post) => ('), [], 'removing one renames nothing');
assert.deepEqual(headRenames('posts.map(({ a }) => (', 'posts.map((post) => ('), [], 'from code the editor does not split, nothing');
// No size limit: a head longer than the old cap is read, and is code the editor does not split, so nothing is renamed.
assert.deepEqual(headRenames('x'.repeat(1_000_001), 'posts.map((post) => ('), []);

console.log('loop-source: ok');
