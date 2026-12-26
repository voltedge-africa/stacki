// Goal: what a Netlify or Vercel sign-in does at its edges: a passing outage does not end an approval, an installer's
// input is closed while `vercel login` keeps its own open, cancelling stops what the CLI started, closing a project
// ends the sign-in so another can start, and quitting ends it.
// Method: the real session manager. Netlify runs the stand-in CLI; Vercel runs Node scripts through the injected
// launcher. Quitting is the `exit` listener the session registers on this process, taken and called directly; closing
// a project is what `project:close` calls (electron/core/appServices.ts).
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, vi, type TestContext } from 'vite-plus/test';
import { setToolPathHome } from '#dist/electron/lib/nodeTools.js';
import { stopAllProcesses } from '#dist/electron/lib/processRunner.js';
import { cancelPendingSignIns, PublishingAccount } from '#dist/electron/project/publishAccount.js';
import { setAppToolsDirectory } from '#dist/electron/project/publishToolInstall.js';
import type { AccountProvider, AccountState } from '#dist/shared/ipc/publishAccount.js';
import { installFakeNetlify, type FakeNetlifyChanges } from '../../helpers/fakeNetlifyCLI.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { alive, startedTree } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const id = '00000000-0000-4000-8000-000000000000';
const deviceURL = 'https://vercel.com/oauth/device?user_code=ABCD-EFGH';
const login = `process.stdout.write('> Visit ${deviceURL}\\n'); process.stdin.on('end', () => process.exit(3)); process.stdin.resume(); setInterval(() => {}, 1000);`;

function folder(context: TestContext): string {
  const root = longTemporaryFolder('webstudio-publish-sessions-');
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}

async function until(account: PublishingAccount, root: string, provider: AccountProvider, kind: AccountState['kind']): Promise<void> {
  await waitFor({
    what: `the sign-in reaching ${kind}`,
    read: () => account.request(root, { id, provider, action: 'status' }).kind,
    until: (state: AccountState['kind']) => state === kind,
    pollCountMax: 600,
  });
}

function netlify(context: TestContext, scenario: FakeNetlifyChanges) {
  const root = folder(context);
  setAppToolsDirectory(folder(context));
  setToolPathHome(root);
  writeFileSync(path.join(root, 'package.json'), '{"name":"site"}');
  installFakeNetlify(root, scenario);
  const account = new PublishingAccount();
  account.netlifyTiming = { intervalMs: 5, checkTimeoutMs: 5_000, failuresMax: 3 };
  context.onTestFinished(() => {
    account.request(root, { id, provider: 'netlify', action: 'cancel' });
    setAppToolsDirectory(undefined);
  });
  return { root, account };
}

function vercel(context: TestContext, scripts: { readonly install?: string; readonly login: string }) {
  const root = folder(context);
  const children: ChildProcessWithoutNullStreams[] = [];
  const account = new PublishingAccount(
    (_root, _provider, step) => {
      const script = step.kind === 'installing' ? (scripts.install ?? '') : scripts.login;
      // A group of its own, as the real launcher gives a CLI that starts children.
      const child = spawn(process.execPath, ['-e', script], { cwd: root, stdio: 'pipe', detached: process.platform !== 'win32' });
      children.push(child);
      return child;
    },
    () => scripts.install === undefined,
  );
  context.onTestFinished(() => {
    account.request(root, { id, provider: 'vercel', action: 'cancel' });
    for (const child of children) {
      child.kill('SIGKILL');
    }
  });
  return { root, account, children };
}

test('checks that fail in passing do not end a Netlify sign-in: an answer starts the count again', async (context) => {
  const { root, account } = netlify(context, { checks: ['offline', 'offline', 'pending', 'offline', 'offline', 'authorized'] });
  account.request(root, { id, provider: 'netlify', action: 'start' });
  await until(account, root, 'netlify', 'complete');
});

test('closing a project ends a sign-in under way, so another can start', async (context) => {
  const { root, account, children } = vercel(context, { login });
  account.request(root, { id, provider: 'vercel', action: 'start' });
  await until(account, root, 'vercel', 'browser');
  const processId = children[0]?.pid;
  assert.ok(processId !== undefined);
  cancelPendingSignIns();
  await stopAllProcesses();
  assert.equal(account.request(root, { id, provider: 'vercel', action: 'status' }).kind, 'cancelled');
  await waitFor({ what: 'the login to end', read: () => alive(processId), until: (running) => !running });
  const next = '11111111-1111-4111-8111-111111111111';
  assert.equal(account.request(folder(context), { id: next, provider: 'vercel', action: 'start' }).kind, 'starting');
  account.cancel();
});

test('stopping the app’s processes leaves a sign-in running, and quitting ends it', async (context) => {
  const { root, account, children } = vercel(context, { login });
  const exits = vi.spyOn(process, 'once');
  context.onTestFinished(() => exits.mockRestore());
  account.request(root, { id, provider: 'vercel', action: 'start' });
  await until(account, root, 'vercel', 'browser');
  const child = children[0];
  assert.ok(child?.pid !== undefined);
  const processId = child.pid;
  await stopAllProcesses();
  assert.equal(alive(processId), true);
  assert.equal(account.request(root, { id, provider: 'vercel', action: 'status' }).kind, 'browser');
  const quitting = exits.mock.calls.find(([event]) => event === 'exit')?.[1];
  assert.ok(quitting !== undefined);
  Reflect.apply(quitting, process, [0]);
  await waitFor({ what: 'the login to end', read: () => alive(processId), until: (running) => !running });
});

test('an installer finds its input closed, and the login that follows keeps its own open', async (context) => {
  const install = `process.stdin.on('end', () => process.exit(0)); process.stdin.resume();`;
  const { root, account, children } = vercel(context, { install, login });
  assert.equal(account.request(root, { id, provider: 'vercel', action: 'start' }).kind, 'installing');
  await until(account, root, 'vercel', 'browser');
  assert.equal(children.length, 2);
  assert.equal(children[1]?.exitCode ?? undefined, undefined);
});

test('cancelling a Vercel sign-in stops what its launcher started', { skip: process.platform === 'win32' }, async (context) => {
  const launcher = `
const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
require('node:fs').writeFileSync('ids.json', JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);`;
  const { root, account } = vercel(context, { login: launcher });
  account.request(root, { id, provider: 'vercel', action: 'start' });
  const processIds = await startedTree(path.join(root, 'ids.json'));
  assert.equal(account.request(root, { id, provider: 'vercel', action: 'cancel' }).kind, 'cancelled');
  await waitFor({ what: 'the launcher and its child to end', read: () => processIds.some(alive), until: (running) => !running });
});
