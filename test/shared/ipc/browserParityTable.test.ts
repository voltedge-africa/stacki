// Goal: nothing is added to the bridge or the menu without saying what a browser's tab gets of it, and what the
// table says is true: the server registers every channel it is said to answer, the suites it names exist, and
// docs/browser-parity.md is what the table renders to.
// Method: the built tables against the bridge table and the menu's list, the services registered on a recording
// registry (test/helpers/serverHarness.ts), and the report script's own rendering.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { BRIDGE_EVENTS, BRIDGE_INVOKE, BRIDGE_INVOKE_SHAPED, BRIDGE_SEND } from '#dist/shared/ipc/bridgeTable.js';
import { APP_METHOD_PARITY, BROWSER_SUITES, MENU_PARITY, METHOD_PARITY } from '#dist/shared/ipc/browserParity.js';
import { applicationMenus } from '#dist/shared/ipc/menuCommands.js';
import { APP_METHOD_NAMES } from '#dist/shared/properties/appsRpc.js';
import { PARITY_DOCUMENT, renderParityDocument } from '../../../scripts/reports/browserParity.mts';
import { serverHarness } from '../../helpers/serverHarness.ts';

const parity = new Map<string, { readonly tab: 'server' | 'page'; readonly suite?: string }>(Object.entries(METHOD_PARITY));

test('every method of the bridge has a parity row, and no row is left over', () => {
  const methods = [BRIDGE_INVOKE, BRIDGE_INVOKE_SHAPED, BRIDGE_SEND, BRIDGE_EVENTS].flatMap((table) => Object.keys(table));
  assert.deepEqual(new Set(parity.keys()), new Set([...methods, 'platform', 'getFilePath', 'onMenu']));
});

test('every command of the menu has a parity row', () => {
  const shapes = [true, false].flatMap((isMac) => [true, false].map((isDev) => ({ isMac, isDev })));
  const commands = shapes
    .flatMap((shape) => applicationMenus(shape))
    .flatMap((menu) => menu.entries)
    .flatMap((entry) => (entry.kind === 'command' ? [entry.command] : []));
  assert.deepEqual(
    commands.filter((command) => !(command in MENU_PARITY)),
    [],
  );
});

test('the server answers every call a tab is said to get from it', (context) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-parity-table-'));
  const harness = serverHarness(userData);
  context.onTestFinished(async () => {
    harness.dispose();
    await harness.stopped();
    fs.rmSync(userData, { recursive: true, force: true });
  });
  harness.call('registerSendChannels');
  const calls = [...Object.entries(BRIDGE_INVOKE), ...Object.entries(BRIDGE_INVOKE_SHAPED).map(([method, row]) => [method, row.channel] as const)];
  const unanswered = calls.filter(([method, channel]) => parity.get(method)?.tab === 'server' && !harness.handlers.has(channel)).map(([method]) => method);
  assert.deepEqual(unanswered, []);
  for (const [method, row] of Object.entries(BRIDGE_SEND)) {
    assert.doesNotThrow(() => harness.post(row.channel, undefined), method);
  }
});

test('every method of the Apps API has a parity row', () => {
  assert.deepEqual(new Set(Object.keys(APP_METHOD_PARITY)), new Set(APP_METHOD_NAMES));
});

test('every suite a row names is a file', () => {
  for (const suite of BROWSER_SUITES) {
    assert.ok(fs.existsSync(path.resolve('test/electron/http', `${suite}.test.ts`)), suite);
  }
});

test('the written document is what the table renders to', () => {
  assert.equal(fs.readFileSync(PARITY_DOCUMENT, 'utf8'), renderParityDocument(), 'run: node scripts/reports/browserParity.mts');
});
