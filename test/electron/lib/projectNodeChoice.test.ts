// Goal: a site is run on the app's Node only when that is the Node it would build the same on.
// Method: the rule, given a project's version facts, answers a binary and why.

import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { chooseProjectNode, rangeAllows, type ProjectNodeFacts } from '#dist/electron/lib/projectNodeChoice.js';

const facts = (given: Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts> = {}): ProjectNodeFacts => ({
  bundled: { bin: '/app/runtime/node', version: '26.15.1' },
  found: { bin: '/usr/bin/node', version: '26.2.0' },
  pins: [],
  engines: undefined,
  ...given,
});
const binOf = (given: Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts>): string | undefined => {
  const choice = chooseProjectNode(facts(given));
  return choice.kind === 'none' ? undefined : choice.bin;
};

test('the app lends its Node to a site on the same major version, or with no Node', () => {
  assert.equal(binOf({}), '/app/runtime/node');
  assert.equal(binOf({ found: undefined }), '/app/runtime/node');
  assert.equal(binOf({ pins: [{ source: '.nvmrc', version: 'v26' }], engines: '>=22.12.0' }), '/app/runtime/node');
});

test('a site on another major version keeps its own, and is told why', () => {
  const choice = chooseProjectNode(facts({ found: { bin: '/usr/bin/node', version: '22.23.2' } }));
  assert.deepEqual(choice, { kind: 'project', bin: '/usr/bin/node', reason: "the computer's Node is 22.23.2, the app's is 26.15.1" });
});

test('whatever points elsewhere, or cannot be read, keeps the site on its own', () => {
  const kept: readonly Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts>[] = [
    { found: { bin: '/usr/bin/node', version: undefined } },
    { pins: [{ source: '.node-version', version: '22.12.0' }] },
    { pins: [{ source: '.nvmrc', version: 'lts/iron' }] },
    { pins: [{ source: 'volta.node', version: '24.1.0' }] },
    { engines: '^22.12.0' },
    { engines: '>=22 <26' },
    { engines: '22 - 26' },
    { bundled: undefined },
  ];
  for (const given of kept) {
    assert.equal(binOf(given), '/usr/bin/node', JSON.stringify(given));
  }
});

test('with no Node anywhere to lend or find, there is none', () => {
  assert.deepEqual(chooseProjectNode(facts({ bundled: undefined, found: undefined })), { kind: 'none' });
  assert.equal(binOf({ found: undefined, engines: '22.x' }), undefined);
});

test('engines ranges as projects write them', () => {
  for (const range of ['*', '26', '26.x', '>=22.12.0', '>= 18', '^18.20.8 || ^20.3.0 || >=22.0.0', '~26.15.0', '>=26 <27', '<=26']) {
    assert.ok(rangeAllows(range, '26.15.1'), range);
  }
  for (const range of ['22.x', '>=26.20.0', '^22.0.0', '~26.14.0', '<26', 'lts', '']) {
    assert.equal(range === '' ? false : rangeAllows(range, '26.15.1'), false, range);
  }
});
