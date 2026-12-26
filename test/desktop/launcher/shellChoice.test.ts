// Goal: a launch takes Webstudio's own shell only where the system can load it, and says which it took and why.
// Method: the rule as facts in and a program and a line out; and what packaging writes, read back by the launcher's own
// reader from a folder of the test's. No program is built or started.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { chooseShell, readShellFacts, type ShellFacts } from '../../../desktop/launcher/shellChoice.mts';
import { placeOwnShell } from '../../../desktop/scripts/packageApp.mts';

type Changes = { readonly [Fact in keyof ShellFacts]?: ShellFacts[Fact] };
const RELEASED = '/app/shell/webstudio';
const OWN = { program: 'own/webstudio', glibc: '2.34', library: 'libwebkit2gtk-4.1.so.0', sha256: 'x' };
const chosen = (facts: Changes): ReturnType<typeof chooseShell> => chooseShell(RELEASED, { own: OWN, systemGlibc: '2.35', library: 'present', ...facts });

test('ours is chosen where its C library and WebKit are', () => {
  for (const systemGlibc of ['2.34', '2.35', '2.100']) {
    assert.equal(chosen({ systemGlibc }).program, '/app/shell/own/webstudio', systemGlibc);
  }
  assert.match(chosen({}).line, /Webstudio's own/);
});

test('the released one is chosen otherwise, with the reason', () => {
  const cases: readonly (readonly [Changes, RegExp])[] = [
    [{ own: undefined }, /has no other/],
    [{ systemGlibc: '2.31' }, /needs glibc 2\.34 and this system has 2\.31/],
    [{ systemGlibc: '2.4' }, /has 2\.4/],
    [{ systemGlibc: undefined }, /names none/],
    [{ library: 'absent' }, /libwebkit2gtk-4\.1\.so\.0, which this system does not have/],
  ];
  for (const [facts, why] of cases) {
    const choice = chosen(facts);
    assert.equal(choice.program, RELEASED);
    assert.match(choice.line, why);
  }
});

test('what packaging places beside the released program is what the launcher reads', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-own-shell-'));
  onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const released = path.join(folder, 'webstudio');
  assert.equal(readShellFacts(released, {}).own, undefined);
  const built = path.join(folder, 'built');
  const bytes = Buffer.from('\0GLIBC_2.2.5\0GLIBC_2.34\0');
  fs.writeFileSync(built, bytes);
  placeOwnShell(folder, built);
  const libraries = path.join(folder, 'libraries');
  fs.mkdirSync(libraries);
  fs.writeFileSync(path.join(libraries, OWN.library), '');
  const facts = readShellFacts(released, { LD_LIBRARY_PATH: libraries });
  assert.deepEqual(facts.own, { ...OWN, sha256: createHash('sha256').update(bytes).digest('hex') });
  assert.equal(facts.library, 'present');
  assert.deepEqual(fs.readFileSync(path.join(folder, 'own', 'webstudio')), bytes);
});
