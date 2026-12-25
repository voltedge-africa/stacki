// Goal: opening the AI panel installs nothing. The panel looks at where the agent's CLI stands, which may find a
// signed-in agent whose connector is missing; the connector is downloaded only when the person presses for it.
// Method: the chats' store over a stand-in bridge that answers as main does and records what it was asked to install.
import assert from 'node:assert/strict';
import { afterAll, beforeAll, test } from 'vite-plus/test';
import type * as StoreModule from '../../../src/features/ai/aiStore.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const installed: unknown[] = [];
const ready = { agent: 'claude', step: 'ready', account: { source: 'account' } };
const answers: Readonly<Record<string, (payload: unknown) => unknown>> = {
  aiAgents: () => ({
    trusted: true,
    agents: [{ agent: 'claude', state: 'needs-install', adapterVersion: '1.0.0', downloadMegabytes: 72 }],
    options: [],
    remembered: {},
  }),
  aiChats: () => ({ chats: [], sections: [] }),
  aiSetup: () => ready,
  aiInstallAgent: (payload) => {
    installed.push(payload);
    return { ok: true, value: { agent: 'claude', state: 'ready', running: false } };
  },
};
const bridge: unknown = new Proxy(
  {},
  {
    // Every subscription is one that never pushes; every other method answers from the table above.
    get: (_target, name) =>
      typeof name === 'string' && name.startsWith('on') ? () => () => {} : (payload: unknown) => Promise.resolve(answers[String(name)]?.(payload)),
  },
);

const isStore = (value: unknown): value is typeof StoreModule => typeof value === 'object' && value !== null && 'runSetup' in value;
const earlier = Object.getOwnPropertyDescriptor(globalThis, 'window');
let store: typeof StoreModule;

beforeAll(() => {
  Object.defineProperty(globalThis, 'window', { value: { avb: bridge }, configurable: true, writable: true });
  const loaded = loadRendererModule('src/features/ai/aiStore.ts');
  assert.ok(isStore(loaded));
  store = loaded;
});

afterAll(() => {
  if (earlier === undefined) {
    Reflect.deleteProperty(globalThis, 'window');
  } else {
    Object.defineProperty(globalThis, 'window', earlier);
  }
});

test('looking at a signed-in agent installs nothing; signing in by hand goes on to install', async () => {
  await store.loadAiProject('/site');
  await store.runSetup('claude', { kind: 'detect' });
  assert.equal(store.aiState().setups.get('claude')?.step, 'ready');
  assert.deepEqual(installed, []);
  assert.equal(store.aiState().agents[0]?.state, 'needs-install', 'the panel still offers the install');
  await store.runSetup('claude', { kind: 'signIn' });
  assert.equal(installed.length, 1);
});
