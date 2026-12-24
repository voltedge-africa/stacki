// Goal: what stands in the way of a second job is refused as before: while a project publishes, its repository cannot
// be changed and Worker setup cannot run, and no other project can start to publish.
// Method: the real IPC handlers on a temporary site whose build waits for a file, so the publish is still running
// while each request is made. The app's own registrar parses each request, over a stand-in for Electron's ipcMain.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { registerPublishHandlers } from '#dist/electron/handlers/publishHandlers.js';
import { createIpcRegistrar } from '#dist/electron/lib/ipcRegistrar.js';
import { DEFAULT_PUBLISH_CONFIG } from '#dist/shared/properties/publishConfig.js';
import { record } from '#dist/shared/core/boundary.js';
import { fakeLinkStore, publishSite, write } from '../../helpers/publishSite.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const WAIT = `const fs = require('node:fs'); const wait = setInterval(() => { if (fs.existsSync(RELEASE)) { clearInterval(wait); process.exit(1); } }, 20);`;

test('a running publish refuses repository changes, Worker setup and a second project', async (context) => {
  const site = await publishSite(context, {
    publish: { ...DEFAULT_PUBLISH_CONFIG, customHosting: { deploy: 'script', script: 'ship' } },
  });
  const other = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  const release = `${site.directory}/release`;
  write(site.root, 'package.json', JSON.stringify({ scripts: { build: 'node wait.cjs', ship: 'node wait.cjs' } }));
  write(site.root, 'wait.cjs', WAIT.replace('RELEASE', JSON.stringify(release)));
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const electron: Parameters<typeof createIpcRegistrar>[0] = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
  };
  registerPublishHandlers(
    {
      ipcMain: { handle: createIpcRegistrar(electron) },
      assertInProject: (file: string) => file,
    },
    fakeLinkStore(site.userData),
  );
  const ask = async (channel: string, input: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    assert.ok(handler !== undefined, channel);
    // The registrar's listener takes Electron's event first, which these handlers never read.
    return Reflect.apply(handler, undefined, [{}, input]);
  };
  const state = async () => record(await ask('publish:state', site.root));
  assert.equal(record(await ask('publish:start', { projectPath: site.root, target: 'hosting' }))['kind'], 'running');
  const request = { action: 'connect', account: 'owner', repository: 'owner/site', revision: 'a'.repeat(64) };
  const repository = record(await ask('publish:repository', { projectPath: site.root, request }));
  assert.equal(repository['ok'], false);
  assert.match(String(repository['error']), /Wait for publishing to finish/);
  const setup = record(await ask('publish:workerSetup', { projectPath: site.root, worker: { accountId: 'account', project: 'site' } }));
  assert.equal(setup['kind'], 'failed');
  assert.equal(record(setup['messageRef'])['key'], 'publish.worker.setup.busy');
  await assert.rejects(ask('publish:start', { projectPath: other.root, target: 'github' }), /Another project/);
  assert.equal((await state())['kind'], 'running');
  write(site.directory, 'release', '');
  await waitFor({ what: 'the publish to end', read: state, until: (now) => now['kind'] !== 'running', pollCountMax: 3000 });
});
