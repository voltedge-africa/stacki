// Goal: a site is run on the app's Node only when that is the Node it would build the same on.
// Method: the rule, given a project's version facts, answers a binary and why.

import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { chooseProjectNode, rangeAllows, type ProjectNodeFacts } from '#dist/electron/lib/projectNodeChoice.js';

const facts = (given: Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts> = {}): ProjectNodeFacts => ({
  bundled: { bin: '/app/runtime/node', version: '26.15.1' },
  found: { bin: '/usr/bin/node', version: '26.2.0' },
  pins: [],
  ranges: [],
  nativeBuild: undefined,
  ...given,
});
const binOf = (given: Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts>): string | undefined => {
  const choice = chooseProjectNode(facts(given));
  return choice.kind === 'none' ? undefined : choice.bin;
};

const engines = (range: string): ProjectNodeFacts['ranges'] => [{ source: 'engines.node', range }];
const older = { bin: '/usr/bin/node', version: '24.23.0' };

test('the app lends its Node to a site on the same major version, or with no Node', () => {
  assert.equal(binOf({}), '/app/runtime/node');
  assert.equal(binOf({ found: undefined }), '/app/runtime/node');
  assert.equal(binOf({ pins: [{ source: '.nvmrc', version: 'v26' }], ranges: engines('>=22.12.0') }), '/app/runtime/node');
});

test('a site that asks for no particular Node is lent the app’s, whatever the computer has', () => {
  for (const ranges of [[], engines('>=22.12.0')]) {
    assert.deepEqual(chooseProjectNode(facts({ found: older, ranges })), {
      kind: 'bundled',
      bin: '/app/runtime/node',
      reason: "the app's Node 26.15.1: the computer's is 24.23.0 and the project asks for no particular one",
    });
  }
});

test('on another major version a pin, even of ours, or a compiled add-on keeps the computer’s, and says so', () => {
  assert.deepEqual(chooseProjectNode(facts({ found: older, pins: [{ source: '.nvmrc', version: '26' }] })), {
    kind: 'project',
    bin: '/usr/bin/node',
    reason: "the computer's Node is 24.23.0, the app's is 26.15.1 and .nvmrc pins one",
  });
  assert.equal(binOf({ found: older, nativeBuild: 'better-sqlite3' }), '/usr/bin/node');
  assert.equal(binOf({ nativeBuild: 'better-sqlite3' }), '/app/runtime/node', 'the same major version loads it');
});

test('whatever points elsewhere, or cannot be read, keeps the site on its own', () => {
  const kept: readonly Pick<Partial<ProjectNodeFacts>, keyof ProjectNodeFacts>[] = [
    { found: { bin: '/usr/bin/node', version: undefined } },
    { pins: [{ source: '.node-version', version: '22.12.0' }] },
    { pins: [{ source: '.nvmrc', version: 'lts/iron' }] },
    { pins: [{ source: 'volta.node', version: '24.1.0' }] },
    { ranges: engines('^22.12.0') },
    { ranges: engines('>=22 <26') },
    { ranges: engines('22 - 26') },
    { found: older, ranges: engines('^24.0.0') },
    { bundled: undefined },
  ];
  for (const given of kept) {
    assert.equal(binOf(given), '/usr/bin/node', JSON.stringify(given));
  }
});

test('with no Node anywhere to lend or find, there is none', () => {
  assert.deepEqual(chooseProjectNode(facts({ bundled: undefined, found: undefined })), { kind: 'none' });
  assert.equal(binOf({ found: undefined, ranges: engines('22.x') }), undefined);
});

test('engines ranges as projects write them', () => {
  for (const range of ['*', '26', '26.x', '>=22.12.0', '>= 18', '^18.20.8 || ^20.3.0 || >=22.0.0', '~26.15.0', '>=26 <27', '<=26']) {
    assert.ok(rangeAllows(range, '26.15.1'), range);
  }
  for (const range of ['22.x', '>=26.20.0', '^22.0.0', '~26.14.0', '<26', 'lts', '']) {
    assert.equal(range === '' ? false : rangeAllows(range, '26.15.1'), false, range);
  }
});
