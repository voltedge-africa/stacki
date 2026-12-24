// Goal: a production publish to a provider pushes, deploys once and records it; a deploy that fails keeps the push and
// records nothing; a destination whose branch GitHub rejects is not claimed; a commit past its time limit says so.
// Method: the real publisher on temporary Git projects with a local bare remote, the site's own stand-in deploy CLI,
// and Git hooks that reject or stall. Nothing reaches a host.
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { MAIN_LIMITS } from '#dist/electron/lib/mainLimits.js';
import { DesktopPublisher } from '#dist/electron/project/publisher.js';
import { readDeploymentReceipt } from '#dist/electron/project/publishReceipt.js';
import { DEFAULT_PUBLISH_CONFIG } from '#dist/shared/properties/publishConfig.js';
import { deployCalls, finished, publishSite, scriptsRun, write } from '../../helpers/publishSite.ts';
import { destinationSite, destinationsFile, entry, publishDestination, publisherFor } from '../../helpers/publishDestinations.ts';

const posix = { skip: process.platform === 'win32' };
const WORKERS = { provider: 'cloudflare-workers', accountId: 'account', project: 'site' } as const;

async function workerSite(context: TestContext) {
  const publish = { ...DEFAULT_PUBLISH_CONFIG, hosting: WORKERS, beforePublish: ['before'], afterPublish: ['after'] };
  const site = await publishSite(context, { publish, files: { 'wrangler.json': '{"name":"site","assets":{"directory":"./dist"}}' } });
  write(site.root, 'page.txt', 'A draft');
  return site;
}

function hook(repository: string, name: string, script: string): void {
  write(repository, path.join('hooks', name), `#!/bin/sh\n${script}\n`);
  chmodSync(path.join(repository, 'hooks', name), 0o755);
}

test('a production publish to a provider pushes, deploys once and records it', async (context) => {
  const site = await workerSite(context);
  const publisher = new DesktopPublisher();
  publisher.start(site.root, 'all', 'Update');
  assert.deepEqual(await finished(publisher, site.root), { kind: 'done', github: true, hosting: true });
  assert.deepEqual(scriptsRun(site.calls()), ['before', 'build', 'after']);
  const [deploy, ...others] = deployCalls(site.calls());
  assert.equal(others.length, 0);
  assert.equal(deploy?.tool, 'wrangler');
  assert.equal(deploy?.argv[0], 'deploy');
  assert.equal(deploy?.config?.['account_id'], 'account');
  assert.equal(await site.revision(site.remote, 'refs/heads/main'), await site.revision(site.root, 'HEAD'));
  assert.ok((await readDeploymentReceipt(site.root)) !== undefined);
});

test('a provider deploy that fails keeps the push, records nothing and runs no after-publish script', async (context) => {
  const site = await workerSite(context);
  write(site.root, 'node_modules/wrangler/run.cjs', '#!/usr/bin/env node\nprocess.exit(1);\n');
  const publisher = new DesktopPublisher();
  publisher.start(site.root, 'all', 'Update');
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.messageRef?.key, 'publish.command.exitFailed');
  assert.deepEqual([state.github, state.hosting], [true, false]);
  assert.deepEqual(scriptsRun(site.calls()), ['before', 'build']);
  assert.equal(await readDeploymentReceipt(site.root), undefined);
});

test('a destination branch GitHub rejects is not claimed as pushed or recorded', posix, async (context) => {
  const staging = entry('staging', { kind: 'github-branch', branch: 'staging' });
  const site = await destinationSite(context, { provider: 'none' }, destinationsFile([staging]));
  hook(site.remote, 'pre-receive', 'exit 1');
  const refs = await site.refs();
  const state = await publishDestination(site, publisherFor(), 'staging');
  assert.ok(state.kind === 'failed');
  assert.equal(state.messageRef?.key, 'error.publish.commandFailed');
  assert.deepEqual([state.github, state.hosting], [false, false]);
  assert.equal(await site.refs(), refs);
  assert.equal(await readDeploymentReceipt(site.root, 'staging'), undefined);
});

test('a commit whose hook does not end is given up at its time limit, with nothing committed', posix, async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  write(site.root, 'page.txt', 'A draft');
  hook(path.join(site.root, '.git'), 'pre-commit', 'exec sleep 30');
  const previous = MAIN_LIMITS.commitTimeoutMs;
  Reflect.set(MAIN_LIMITS, 'commitTimeoutMs', 2_000);
  context.onTestFinished(() => void Reflect.set(MAIN_LIMITS, 'commitTimeoutMs', previous));
  const head = await site.revision(site.root, 'HEAD');
  const publisher = new DesktopPublisher();
  publisher.start(site.root, 'github', 'Update');
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.messageRef?.key, 'git.error.timedOut');
  assert.equal(state.github, false);
  assert.equal(await site.revision(site.root, 'HEAD'), head);
});
