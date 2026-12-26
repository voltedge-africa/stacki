// Goal: a running publish stops only when the person asks. Closing its project leaves it running. Stop ends every
// process it started, removes its temporary folder, leaves the person's repository and dependencies as they were, and
// says what went out: never "nothing" when something may have. Method: the real publisher on temporary Git projects with
// a local bare remote. A build, hook, script, filter or transport blocks on a stand-in that records its own and a child's
// process ids and waits to be released, so each test stops at a known step and never on a timer. Closing a project goes
// through the main process's own `project:close` handler.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, vi, type TestContext } from 'vite-plus/test';
import { Effect } from 'effect';
import { git } from '#dist/electron/lib/nodeTools.js';
import type { DeployTransport } from '#dist/electron/project/deployRequest.js';
import { DesktopPublisher } from '#dist/electron/project/publisher.js';
import { pushBranch } from '#dist/electron/project/publishDestinationBranch.js';
import { PublishRun } from '#dist/electron/project/publishRun.js';
import { PUBLISH_TEMPORARY_SEAMS } from '#dist/electron/project/publishTemporary.js';
import { DEFAULT_PUBLISH_CONFIG } from '#dist/shared/properties/publishConfig.js';
import { parseBackgroundPublish, parsePublishRunId, type DesktopPublishState, type PublishRunId } from '#dist/shared/properties/publishState.js';
import { serverHarness } from '../../helpers/serverHarness.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { fakeLinkStore, finished, publishSite, REPOSITORY_URL, scriptsRun, write } from '../../helpers/publishSite.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const SCRIPTED = { ...DEFAULT_PUBLISH_CONFIG, customHosting: { deploy: 'script', script: 'ship' } };
const LINKED = { ...DEFAULT_PUBLISH_CONFIG, customHosting: { deploy: 'link' } };
const LINK = 'https://api.host.example/deploy_hooks/token';

// It ends by itself after a minute, so a failed test leaves nothing behind for good.
const BLOCKER = `const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const directory = __dirname;
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
fs.writeFileSync(path.join(directory, 'pids.tmp'), JSON.stringify([process.pid, child.pid]));
fs.renameSync(path.join(directory, 'pids.tmp'), path.join(directory, 'pids'));
const end = (code) => { child.kill(); process.exit(code); };
setInterval(() => { if (fs.existsSync(path.join(directory, 'release'))) end(0); }, 20);
setTimeout(() => end(1), 60000);
`;

// The program ends cleanly at once and leaves a child holding its output, as a script that uploads in the background does.
const LEAVER = `const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' });
child.unref();
fs.writeFileSync(path.join(__dirname, 'pids.tmp'), JSON.stringify([process.pid, child.pid]));
fs.renameSync(path.join(__dirname, 'pids.tmp'), path.join(__dirname, 'pids'));
`;

/** A program that blocks until released, and the ways to run it from a hook or a package script. */
function blocker(context: TestContext, source = BLOCKER) {
  const directory = longTemporaryFolder('webstudio-stop-block-');
  context.onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }));
  const program = path.join(directory, 'block.cjs');
  fs.writeFileSync(program, source);
  const command = `"${process.execPath.replaceAll('\\', '/')}" "${program.replaceAll('\\', '/')}"`;
  const pids = path.join(directory, 'pids');
  return {
    command,
    program,
    hook(repository: string, name: string): void {
      const folder = path.join(repository, fs.existsSync(path.join(repository, '.git')) ? '.git' : '', 'hooks');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, name), `#!/bin/sh\nexec ${command}\n`, { mode: 0o755 });
    },
    /** The blocked program's id and its child's, once it is running. */
    async started(): Promise<readonly number[]> {
      const source = await waitFor({
        what: 'the blocked step to start',
        read: () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8') : ''),
        until: (text) => text !== '',
        pollIntervalMs: 20,
        pollCountMax: 1500,
      });
      const value: unknown = JSON.parse(source);
      assert.ok(Array.isArray(value));
      return value.map(Number);
    },
    release: () => fs.writeFileSync(path.join(directory, 'release'), ''),
  };
}

function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(processIds: readonly number[]): Promise<void> {
  await waitFor({
    what: 'the run’s processes to end',
    read: () => processIds.filter(alive),
    until: (left) => left.length === 0,
    pollIntervalMs: 20,
    pollCountMax: 500,
  });
}

function scripts(entries: Readonly<Record<string, string>>): string {
  return JSON.stringify({ scripts: { build: 'node record.cjs build', ship: 'node record.cjs ship', before: 'node record.cjs before', ...entries } });
}

/**
 * Watches for the end of `npm run <script>`, the program the runner itself started. The script's own process ends before
 * npm does, and a stop in between cuts off a step that is still running: only npm's end is the end the runner is told of.
 */
function watchScript(context: TestContext, script: string) {
  const spawned = vi.spyOn(childProcess, 'spawn');
  context.onTestFinished(() => spawned.mockRestore());
  const started = () =>
    spawned.mock.results
      .flatMap((result) => (result.type === 'return' ? [result.value] : []))
      .find((child) => child.spawnargs.at(-2) === 'run' && child.spawnargs.at(-1) === script);
  // Node sets the exit code and tells the runner in the same turn, so a code read here is one the runner has heard.
  return {
    exited: () =>
      waitFor({
        what: `npm run ${script} to exit`,
        read: () => started()?.exitCode ?? undefined,
        until: (code) => code !== undefined,
        pollIntervalMs: 20,
        pollCountMax: 1500,
      }),
  };
}

/** A publisher whose temporary folders are its own, so what a stopped run leaves can be seen. */
function isolated(
  context: TestContext,
  options: ConstructorParameters<typeof DesktopPublisher>[1] = {},
  remove: (directory: string) => Promise<void> = PUBLISH_TEMPORARY_SEAMS.remove,
) {
  const temporary = longTemporaryFolder('webstudio-stop-temporary-');
  context.onTestFinished(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const publisher = new DesktopPublisher({ ...PUBLISH_TEMPORARY_SEAMS, remove, temporaryRoot: () => temporary, log: () => undefined }, options);
  return { publisher, left: () => fs.readdirSync(temporary) };
}

function runOf(state: DesktopPublishState): PublishRunId {
  assert.ok(state.kind !== 'idle');
  assert.ok(state.run !== undefined);
  return state.run;
}

type Site = Awaited<ReturnType<typeof publishSite>>;

async function assertRepositorySound(site: Site, head: string): Promise<void> {
  assert.equal(await site.revision(site.root, 'HEAD'), head);
  assert.equal(fs.existsSync(path.join(site.root, '.git', 'index.lock')), false);
  assert.equal(fs.existsSync(path.join(site.root, 'node_modules', 'wrangler', 'package.json')), true);
}

test('closing the project leaves a deploy running, and it completes', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED, files: { 'package.json': scripts({ ship: block.command }) } });
  const main = serverHarness(site.userData);
  context.onTestFinished(main.dispose);
  const background = async () => parseBackgroundPublish(await main.invoke('publish:background', undefined));
  await main.invoke('project:scan', site.root);
  write(site.root, 'page.txt', 'A draft');
  await main.invoke('publish:start', { projectPath: site.root, target: 'all', commitMessage: 'Update' });
  const processIds = await block.started();
  await main.invoke('project:close', undefined);
  assert.deepEqual(processIds.map(alive), [true, true]);
  const closed = await background();
  assert.ok(closed.kind === 'publish');
  assert.ok(closed.state.kind === 'running');
  assert.equal(closed.state.stop, undefined);
  block.release();
  const ended = await waitFor({
    what: 'the publish to finish',
    read: background,
    until: (found) => found.kind === 'publish' && found.state.kind !== 'running',
    pollIntervalMs: 20,
    pollCountMax: 1500,
  });
  assert.ok(ended.kind === 'publish');
  assert.equal(ended.state.kind, 'done');
});

test('stop during the build ends its processes, removes the copy and sends nothing', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED, files: { 'package.json': scripts({ build: block.command }) } });
  const { publisher, left } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const head = await site.revision(site.root, 'HEAD');
  const refs = await site.refs();
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  const stopping = publisher.stop(run);
  assert.ok(stopping.kind === 'running');
  assert.equal(stopping.stop, 'requested');
  assert.equal(stopping.stepRef?.key, 'publish.status.step.stopping');
  // A second stop does nothing, and publishing again while stopping is the same run.
  assert.deepEqual(publisher.stop(run), stopping);
  assert.deepEqual(publisher.start(site.root, 'all', 'Again'), stopping);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', ownCode: 'started', github: false, hosting: false, handoff: 'github' });
  await gone(processIds);
  assert.deepEqual(left(), []);
  await assertRepositorySound(site, head);
  assert.equal((await git(site.root, ['diff', '--cached', '--name-only'])).stdout, '');
  assert.equal(await site.refs(), refs);
  // Once stopped, the next publish is a new run.
  block.release();
  const next = publisher.start(site.root, 'all', 'Again');
  assert.notEqual(runOf(next), run);
  assert.equal((await finished(publisher, site.root)).kind, 'done');
});

test('a stale id stops nothing, and stopping a finished publish leaves it finished', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED, files: { 'package.json': scripts({ build: block.command }) } });
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const first = runOf(publisher.start(site.root, 'all', 'Update'));
  await block.started();
  publisher.stop(first);
  await finished(publisher, site.root);
  block.release();
  const second = runOf(publisher.start(site.root, 'all', 'Update'));
  assert.deepEqual(publisher.stop(first), { kind: 'idle' });
  const done = await finished(publisher, site.root);
  assert.equal(done.kind, 'done');
  assert.deepEqual(publisher.stop(second), { ...done, run: second });
});

test('stop during a commit hook makes no commit and leaves no lock', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  block.hook(site.root, 'pre-commit');
  const { publisher, left } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const head = await site.revision(site.root, 'HEAD');
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', ownCode: 'started', github: false, hosting: false });
  await gone(processIds);
  assert.deepEqual(left(), []);
  await assertRepositorySound(site, head);
});

test('stop after the commit was made says it is on this computer only', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  block.hook(site.root, 'post-commit');
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const head = await site.revision(site.root, 'HEAD');
  const refs = await site.refs();
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', ownCode: 'started', github: false, hosting: false, commit: 'local' });
  await gone(processIds);
  assert.notEqual(await site.revision(site.root, 'HEAD'), head);
  assert.equal(await site.refs(), refs);
});

test('stop before GitHub took the push says the push is unconfirmed', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED });
  block.hook(site.remote, 'pre-receive');
  const { publisher, left } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const refs = await site.refs();
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), {
    kind: 'stopped',
    ownCode: 'started',
    github: false,
    hosting: false,
    interrupted: 'github',
    handoff: 'github',
  });
  await gone(processIds);
  assert.deepEqual(left(), []);
  assert.equal(await site.refs(), refs);
});

test('stop after GitHub took the push confirms it and does not deploy', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED });
  block.hook(site.remote, 'post-receive');
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', ownCode: 'started', github: true, hosting: false, handoff: 'github' });
  await gone(processIds);
  const head = await site.revision(site.root, 'HEAD');
  assert.equal(await site.revision(site.remote, 'main'), head);
  assert.equal(await site.revision(site.root, 'refs/remotes/origin/main'), head);
});

test('when the push was the last step, a stop that lands after it leaves the publish done', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  block.hook(site.remote, 'post-receive');
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'done', github: true, hosting: false });
});

test('stop during the deploy script says the deploy is unconfirmed', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED, files: { 'package.json': scripts({ ship: block.command }) } });
  const { publisher, left } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  const stopped = { kind: 'stopped', ownCode: 'started', github: true, hosting: false, interrupted: 'hosting', handoff: 'github' };
  assert.deepEqual(await finished(publisher, site.root), stopped);
  await gone(processIds);
  assert.deepEqual(left(), []);
});

test('stop during the deploy link request says the deploy is unconfirmed and does not send it again', async (context) => {
  const site = await publishSite(context, { publish: LINKED });
  const store = fakeLinkStore(site.userData);
  assert.equal((await store.save(site.root, LINK)).ok, true);
  let sent = 0;
  const transport: DeployTransport = (_address, options) => {
    sent += 1;
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  };
  const { publisher } = isolated(context, { deployLinks: store, transport });
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  await waitFor({ what: 'the request', read: () => sent, until: (count) => count === 1, pollIntervalMs: 20, pollCountMax: 1500 });
  publisher.stop(run);
  const stopped = { kind: 'stopped', ownCode: 'started', github: true, hosting: false, interrupted: 'hosting', handoff: 'github' };
  assert.deepEqual(await finished(publisher, site.root), stopped);
  assert.equal(sent, 1);
});

test('stop during an after-publish script keeps the deploy and its record', async (context) => {
  const block = blocker(context);
  const publish = { ...SCRIPTED, afterPublish: ['after'] };
  const site = await publishSite(context, { publish, files: { 'package.json': scripts({ after: block.command }) } });
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  const stopped = { kind: 'stopped', ownCode: 'started', github: true, hosting: true, interrupted: 'afterScripts', handoff: 'script' };
  assert.deepEqual(await finished(publisher, site.root), stopped);
  await gone(processIds);
  assert.equal(fs.existsSync(path.join(site.root, '.git', 'webstudio-deployment.json')), true);
});

// Its exit code confirms nothing: what it left running may be the upload. Stop ends it where it can reach it: macOS and
// Linux signal the process group, which holds the helper. Windows finds nothing under an ended process's id, so there the
// helper is still running afterwards, which is why the answer says it cannot be told.
for (const [name, files, publish, expected] of [
  ['deploy script', 'ship', SCRIPTED, { github: true, interrupted: 'hosting' }],
  ['build', 'build', SCRIPTED, { github: false, interrupted: 'scripts' }],
  ['after-publish script', 'after', { ...SCRIPTED, afterPublish: ['after'] }, { github: true, interrupted: 'afterScripts' }],
] as const) {
  test(`stop after the ${name} exited ends what it left running and calls it unconfirmed`, async (context) => {
    const leave = blocker(context, LEAVER);
    const site = await publishSite(context, { publish, files: { 'package.json': scripts({ [files]: leave.command }) } });
    const { publisher } = isolated(context);
    const npm = watchScript(context, files);
    write(site.root, 'page.txt', 'A draft');
    const run = runOf(publisher.start(site.root, 'all', 'Update'));
    const [, child] = await leave.started();
    assert.ok(child !== undefined);
    assert.equal(await npm.exited(), 0);
    assert.equal(alive(child), true);
    assert.equal(publisher.state(site.root).kind, 'running', 'the run waits for the output to close');
    publisher.stop(run);
    const state = await finished(publisher, site.root);
    assert.ok(state.kind === 'stopped');
    assert.deepEqual({ github: state.github, interrupted: state.interrupted }, expected);
    assert.equal(state.hosting, name === 'after-publish script');
    if (process.platform === 'win32') {
      assert.equal(alive(child), true);
      process.kill(child);
    } else {
      await gone([child]);
    }
  });
}

const STAGING = { id: 'staging', label: 'Staging' };

for (const [name, target, hook, expected] of [
  ['a destination’s push', { kind: 'github-branch', branch: 'staging' }, 'pre-receive', { github: false, hosting: false, interrupted: 'github' }],
  ['a destination’s script', { kind: 'script', script: 'deploy:staging' }, undefined, { github: false, hosting: false, interrupted: 'hosting' }],
] as const) {
  test(`stop during ${name} is told under its name`, async (context) => {
    const block = blocker(context);
    const destination = { ...STAGING, target, buildScript: 'build', beforePublish: [], afterPublish: [] };
    const site = await publishSite(context, {
      publish: DEFAULT_PUBLISH_CONFIG,
      destinations: { version: 1, destinations: [destination] },
      files: hook === undefined ? { 'package.json': scripts({ 'deploy:staging': block.command }) } : {},
    });
    if (hook !== undefined) {
      block.hook(site.remote, hook);
    }
    const { publisher, left } = isolated(context);
    const run = runOf(publisher.start(site.root, 'destination:staging'));
    const processIds = await block.started();
    publisher.stop(run);
    const state = await finished(publisher, site.root);
    assert.ok(state.kind === 'stopped');
    assert.deepEqual(
      { github: state.github, hosting: state.hosting, interrupted: state.interrupted, destination: state.destination },
      { ...expected, destination: STAGING },
    );
    await gone(processIds);
    assert.deepEqual(left(), []);
  });
}

test('the publish of a closed project is found, stopped and dismissed from another', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: SCRIPTED, files: { 'package.json': scripts({ build: block.command }) } });
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  assert.deepEqual(publisher.background(undefined), { kind: 'none' });
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  await block.started();
  assert.deepEqual(publisher.background(site.root), { kind: 'none' });
  const found = publisher.background('/another-project');
  assert.ok(found.kind === 'publish');
  assert.equal(found.run, run);
  assert.equal(found.projectName, 'site');
  // A running publish cannot be dismissed.
  assert.equal(publisher.dismiss(run).kind, 'running');
  publisher.stop(run);
  await finished(publisher, site.root);
  assert.equal(publisher.background(undefined).kind, 'publish');
  assert.deepEqual(publisher.dismiss(run), { kind: 'idle' });
  assert.deepEqual(publisher.background(undefined), { kind: 'none' });
});

/** A step that waits until the test lets it go. */
function held() {
  let open: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    open = resolve;
  });
  let entered = false;
  return {
    release: () => open(),
    async pass(): Promise<void> {
      entered = true;
      await released;
    },
    reached: () => waitFor({ what: 'the held step', read: () => entered, until: Boolean, pollIntervalMs: 20, pollCountMax: 1500 }),
  };
}

/** Removes a publish folder only once the test says so. */
function heldRemoval() {
  const gate = held();
  const remove = async (directory: string): Promise<void> => {
    await gate.pass();
    await PUBLISH_TEMPORARY_SEAMS.remove(directory);
  };
  return { gate, remove };
}

const scriptDestination = (script: string, afterPublish: readonly string[] = []) => ({
  version: 1,
  destinations: [{ ...STAGING, target: { kind: 'script', script }, buildScript: 'build', beforePublish: [], afterPublish }],
});

test('a destination that failed stays failed when stopped while its folder is removed', async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG, destinations: scriptDestination('broken') });
  const { gate, remove } = heldRemoval();
  const { publisher } = isolated(context, {}, remove);
  const run = runOf(publisher.start(site.root, 'destination:staging'));
  await gate.reached();
  const cleaning = publisher.stop(run);
  assert.ok(cleaning.kind === 'running');
  assert.equal(cleaning.stop, 'unavailable');
  gate.release();
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.messageRef?.key, 'publish.command.exitFailed');
  assert.deepEqual(state.destination, STAGING);
  assert.equal(state.handoff, undefined);
});

test('stop during cleanup after success cannot undo it, and is shown as unavailable', async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  const { gate, remove } = heldRemoval();
  const { publisher } = isolated(context, {}, remove);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  await gate.reached();
  const cleaning = publisher.report(site.root);
  assert.ok(cleaning.kind === 'running');
  assert.equal(cleaning.stop, 'unavailable');
  assert.deepEqual(publisher.stop(run), cleaning);
  gate.release();
  assert.deepEqual(await finished(publisher, site.root), { kind: 'done', github: true, hosting: false });
});

// A clean filter is the one program `git add` runs. It passes the private capture through and holds the real index.
const FILTER = `const fs = require('node:fs');
const path = require('node:path');
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const answer = () => process.stdout.write(Buffer.concat(chunks));
  if (process.env.GIT_INDEX_FILE) return answer();
  fs.writeFileSync(path.join(__dirname, 'pids.tmp'), JSON.stringify([process.pid]));
  fs.renameSync(path.join(__dirname, 'pids.tmp'), path.join(__dirname, 'pids'));
  const wait = setInterval(() => { if (fs.existsSync(path.join(__dirname, 'release'))) { clearInterval(wait); answer(); } }, 20);
  setTimeout(() => process.exit(1), 60000).unref();
});
`;

test('stop during git add waits for it, and leaves the changes staged with no lock', async (context) => {
  const filter = blocker(context, FILTER);
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG, files: { '.gitattributes': 'page.txt filter=held\n' } });
  await git(site.root, ['config', 'filter.held.clean', filter.command]);
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const head = await site.revision(site.root, 'HEAD');
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  const processIds = await filter.started();
  publisher.stop(run);
  const stopping = publisher.state(site.root);
  assert.ok(stopping.kind === 'running');
  assert.equal(stopping.stop, 'requested');
  assert.deepEqual(processIds.map(alive), [true]);
  filter.release();
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', github: false, hosting: false });
  await assertRepositorySound(site, head);
  assert.equal((await git(site.root, ['diff', '--cached', '--name-only'])).stdout.trim(), 'page.txt');
});

test('stop during the incoming check sends nothing, and none of the project’s code had run', async (context) => {
  const block = blocker(context);
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  // GitHub is reached over SSH through a program that never answers.
  await git(site.root, ['config', '--remove-section', `url.${site.remote}`]);
  await git(site.root, ['config', 'url.ssh://stand.in/fixture.git.insteadOf', REPOSITORY_URL]);
  await git(site.root, ['config', 'core.sshCommand', block.command]);
  await git(site.root, ['config', 'ssh.variant', 'simple']);
  const { publisher, left } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const head = await site.revision(site.root, 'HEAD');
  const run = runOf(publisher.start(site.root, 'github', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', github: false, hosting: false });
  await gone(processIds);
  assert.deepEqual(left(), []);
  await assertRepositorySound(site, head);
});

test('stop during a before-publish script says the project’s own code may have sent something', async (context) => {
  const block = blocker(context);
  const publish = { ...SCRIPTED, beforePublish: ['before'] };
  const site = await publishSite(context, { publish, files: { 'package.json': scripts({ before: block.command }) } });
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  assert.deepEqual(await finished(publisher, site.root), { kind: 'stopped', ownCode: 'started', github: false, hosting: false, handoff: 'github' });
  await gone(processIds);
});

test('stop during a provider’s own deploy tool says the deploy is unconfirmed', async (context) => {
  const block = blocker(context);
  const publish = { ...DEFAULT_PUBLISH_CONFIG, hosting: { provider: 'vercel', organizationId: 'org', projectId: 'project' } };
  const site = await publishSite(context, { publish });
  write(site.root, 'node_modules/vercel/run.cjs', `#!/usr/bin/env node\nrequire(${JSON.stringify(block.program)});\n`);
  const { publisher } = isolated(context);
  write(site.root, 'page.txt', 'A draft');
  const run = runOf(publisher.start(site.root, 'all', 'Update'));
  const processIds = await block.started();
  publisher.stop(run);
  const stopped = { kind: 'stopped', ownCode: 'started', github: true, hosting: false, interrupted: 'hosting' };
  assert.deepEqual(await finished(publisher, site.root), stopped);
  await gone(processIds);
});

for (const [name, hook, expected] of [
  ['the review branch is being pushed', 'pre-receive', { github: false, interrupted: 'github' }],
  ['the pull request is being asked for', undefined, { github: true, interrupted: 'review' }],
] as const) {
  test(`stop while ${name}`, async (context) => {
    const block = blocker(context);
    const site = await publishSite(context, { publish: { ...DEFAULT_PUBLISH_CONFIG, githubWorkflow: { kind: 'pull-request' } } });
    if (hook !== undefined) {
      block.hook(site.remote, hook);
    }
    vi.stubEnv('GH_TOKEN', 'token_for_the_stand_in');
    const request = held();
    vi.stubGlobal('fetch', (_url: string, options: { readonly signal: AbortSignal }) => {
      void request.pass();
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    });
    context.onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    const { publisher } = isolated(context);
    write(site.root, 'page.txt', 'A draft');
    const run = runOf(publisher.start(site.root, 'github'));
    await (hook === undefined ? request.reached() : block.started());
    publisher.stop(run);
    const state = await finished(publisher, site.root);
    assert.ok(state.kind === 'stopped');
    assert.deepEqual({ github: state.github, interrupted: state.interrupted }, expected);
  });
}

test('a destination’s branch that GitHub already holds is recorded whatever a stop does', async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  await git(site.root, ['push', '--quiet', REPOSITORY_URL, 'main:staging']);
  const head = await site.revision(site.root, 'HEAD');
  const tree = await site.revision(site.root, 'HEAD^{tree}');
  const run = new PublishRun(parsePublishRunId(1), 'destination', () => undefined);
  let recorded = false;
  const confirmed = Effect.promise(async () => {
    await Promise.resolve();
    run.stop();
  }).pipe(
    Effect.andThen(
      Effect.sync(() => {
        recorded = true;
      }),
    ),
  );
  const repository = { branch: 'main', remote: REPOSITORY_URL, environment: process.env };
  const target = { branch: 'staging', label: 'Staging', productionBranches: [] };
  const source = { tree, head, index: '', temporary: site.directory };
  await Effect.runPromiseExit(pushBranch(site.root, repository, target, source, { run, confirmed }), { signal: run.signal });
  assert.equal(recorded, true);
});

test('stop between a confirmed deploy and the after-publish scripts says they did not run', async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG, destinations: scriptDestination('deploy:staging', ['after']) });
  const { publisher } = isolated(context);
  let run: PublishRunId | undefined;
  const now = Date.now.bind(Date);
  // The record of the deploy reads the clock: the one moment between the deploy and what follows it.
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
    if (run !== undefined && new Error().stack?.includes('publisherDestination') === true) {
      publisher.stop(run);
      run = undefined;
    }
    return now();
  });
  context.onTestFinished(() => clock.mockRestore());
  run = runOf(publisher.start(site.root, 'destination:staging'));
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'stopped');
  assert.deepEqual(
    { hosting: state.hosting, skipped: state.skipped, interrupted: state.interrupted },
    { hosting: true, skipped: 'afterScripts', interrupted: undefined },
  );
  assert.equal(scriptsRun(site.calls()).includes('after'), false);
});
