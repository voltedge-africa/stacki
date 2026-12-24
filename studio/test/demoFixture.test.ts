// Goal: the fixture site installs with a real npm wherever a test is started from, `bun run`
// included, where `npm_execpath` names Bun's binary, which Node cannot run.
// Method: give the choice each kind of environment and platform; nothing is spawned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { npmCommand } from './demoFixture';

test('an npm script named by npm_execpath runs through Node, without a shell', () => {
  for (const script of ['/usr/lib/node_modules/npm/bin/npm-cli.js', 'C:\\npm\\bin\\npm-cli.cjs']) {
    assert.deepEqual(npmCommand({ npm_execpath: script }, 'win32'), { command: process.execPath, prefix: [script], shell: false });
  }
});

test('a binary or no npm_execpath falls back to npm on PATH, through a shell only on Windows', () => {
  for (const environment of [{}, { npm_execpath: '' }, { npm_execpath: '/home/me/.bun/bin/bun' }, { npm_execpath: 'C:\\bun\\bun.exe' }]) {
    assert.deepEqual(npmCommand(environment, 'linux'), { command: 'npm', prefix: [], shell: false });
    assert.deepEqual(npmCommand(environment, 'win32'), { command: 'npm', prefix: [], shell: true });
  }
});
