// Goal: what the shell build reads out of other programs' output is read right: the newest C library a built program
// asks for, and the packages to unpack from what apt says it would install.
// Method: the two parsers on short texts of the real shapes. Nothing is built, downloaded or started.

import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { highestGlibc, packagesToUnpack } from '../../../desktop/scripts/buildShell.mts';

test('the newest glibc a program names is found by number, not by text', () => {
  const names = ['GLIBC_2.2.5', 'GLIBC_2.35', 'GLIBC_2.9', 'GLIBCXX_3.4.99', 'GLIBC_PRIVATE'];
  assert.equal(highestGlibc(Buffer.from(`\0${names.join('\0')}\0`)), '2.35');
  assert.equal(highestGlibc(Buffer.from('no versions here\0')), undefined);
});

test('only missing development packages of this architecture are unpacked', () => {
  const said = [
    'Inst libgtk-3-dev (3.24 Ubuntu [amd64])',
    'Inst libgtk-3-0t64 [3.23] (3.24 Ubuntu [amd64])',
    'Inst libx11-dev:i386 (1.8 Ubuntu [i386])',
    'Inst wayland-protocols (1.34 Ubuntu [all])',
    'Conf libgtk-3-dev (3.24 Ubuntu [amd64])',
  ].join('\n');
  assert.deepEqual(packagesToUnpack(said), ['libgtk-3-dev', 'wayland-protocols']);
});
