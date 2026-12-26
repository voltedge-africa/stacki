// Goal: the choice is made from what a project's folder really says, and its programs find the same Node inside.
// Method: folders with the files projects pin a version in, this process standing for the app and for the computer.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { projectNode } from '#dist/electron/lib/projectNode.js';

function site(context: TestContext, files: Readonly<Record<string, string>> = {}): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-project-node-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  return folder;
}

test('a project that pins nothing runs on the app, and finds that Node first', (context) => {
  const { choice, environment } = projectNode(site(context), process.execPath);
  assert.equal(choice.kind, 'bundled');
  const given = environment({ PATH: '/elsewhere' });
  assert.equal(given['PATH'], `${path.dirname(process.execPath)}${path.delimiter}/elsewhere`);
  assert.equal(given['PREFIX'], undefined, 'the same binary needs no word to npm');
});

test('a version file above the project, or a pin in its manifest, keeps the computer’s Node', (context) => {
  const pinned: readonly Readonly<Record<string, string>>[] = [
    { '.nvmrc': '# the team’s\nv1\n' },
    { 'package.json': '{"volta":{"node":"1.0.0"}}' },
    { 'package.json': '{"engines":{"node":"^1.0.0"}}' },
    { 'node_modules/node/package.json': '{"version":"1.0.0"}' },
  ];
  for (const files of pinned) {
    assert.equal(projectNode(site(context, files), process.execPath).choice.kind, 'project', JSON.stringify(files));
  }
  const workspace = site(context, { '.node-version': '1', 'sites/one/package.json': '{}' });
  assert.equal(projectNode(path.join(workspace, 'sites/one'), process.execPath).choice.kind, 'project');
});

test('a pin written after the first answer is read', (context) => {
  const folder = site(context);
  assert.equal(projectNode(folder, process.execPath).choice.kind, 'bundled');
  fs.writeFileSync(path.join(folder, '.nvmrc'), '1\n');
  assert.equal(projectNode(folder, process.execPath).choice.kind, 'project');
});

test.skipIf(process.platform === 'win32')('what a project installed and pins is read, for a computer on another major version', (context) => {
  // A stand-in for the computer's Node that answers as an older one does.
  const computer = path.join(site(context, { node: '#!/bin/sh\necho \'["1.0.0","/computer/bin/node"]\'\n' }), 'node');
  fs.chmodSync(computer, 0o755);
  const kind = (files: Readonly<Record<string, string>>): string => projectNode(site(context, files), computer).choice.kind;
  assert.equal(kind({}), 'bundled');
  assert.equal(kind({ 'node_modules/plain/index.js': '' }), 'bundled');
  assert.equal(kind({ 'node_modules/addon/build/Release/addon.node': '' }), 'project');
  assert.equal(kind({ 'node_modules/.pnpm/addon@1/node_modules/addon/build/Release/addon.node': '' }), 'project');
  assert.equal(kind({ 'node_modules/@scope/addon/prebuilds/linux-x64/node.abi137.node': '' }), 'project');
  assert.equal(kind({ 'node_modules/@scope/addon/prebuilds/linux-x64/node.napi.node': '' }), 'bundled');
  assert.equal(kind({ '.tool-versions': 'nodejs 26.0.0\n' }), 'project');
  assert.equal(kind({ 'mise.toml': '[tools]\nnode = "26"\n' }), 'project');
  assert.equal(kind({ 'node_modules/astro/package.json': '{"engines":{"node":"^1.0.0"}}' }), 'project');
  const given = projectNode(site(context), computer).environment({ PATH: '/computer/bin' });
  assert.equal(given['PREFIX'], process.platform === 'win32' ? '/computer/bin' : '/computer');
});
