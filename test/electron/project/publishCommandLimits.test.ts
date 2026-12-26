// Goal: what bounds a publish command, and what it leaves behind: a time limit and an output limit that kill the whole
// tree outright, a command that is not done while what it started still holds its output, a helper that outlives a
// command that succeeded, and a deploy that runs out of time. A closed project never ends a publish command.
// Method: the real runners on a stand-in deploy CLI in a temporary site, with the two limits lowered in the objects
// the code reads them from, so nothing waits ten minutes or prints half a gigabyte. The stand-in is a shebang script,
// so the cases are skipped on Windows.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { setToolPathHome } from '#dist/electron/lib/nodeTools.js';
import { stopAllProcesses } from '#dist/electron/lib/processRunner.js';
import { deployHosting, runPublishCommand, runPublishCommandOutput } from '#dist/electron/project/publishCommands.js';
import { PLATFORM_LIMITS } from '#dist/shared/core/limits.js';
import { DEFAULT_PUBLISH_CONFIG, PUBLISH_LIMITS } from '#dist/shared/properties/publishConfig.js';
import { FAKE_SITE, installFakeNetlify } from '../../helpers/fakeNetlifyCLI.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { alive, startedTree } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

setToolPathHome(os.homedir());

const posix = { skip: process.platform === 'win32' };
const command = { executable: 'wrangler', arguments: ['deploy'], environment: {} } as const;

function site(context: TestContext, script = ''): string {
  const root = longTemporaryFolder('webstudio-publish-limits-');
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const bin = path.join(root, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'wrangler'), `#!${process.execPath}\n${script}`);
  chmodSync(path.join(bin, 'wrangler'), 0o755);
  return root;
}

function lower(context: TestContext, limits: object, name: string, value: number): void {
  const previous: unknown = Reflect.get(limits, name);
  assert.equal(Reflect.set(limits, name, value), true);
  context.onTestFinished(() => void Reflect.set(limits, name, previous));
}

// A command with a child of its own. Each writes a mark if it is asked to end, which a killed process cannot do.
function tree(end: 'stays' | 'exits', stdio: 'inherit' | 'ignore'): string {
  const mark = `process.on('SIGTERM', () => { require('node:fs').writeFileSync('asked', ''); process.exit(1); });`;
  const child = `${mark} setInterval(() => {}, 1000);`;
  return `
const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: '${stdio}' });
require('node:fs').writeFileSync('ids.json', JSON.stringify([process.pid, child.pid]));
${end === 'stays' ? `${mark} setInterval(() => {}, 1000);` : 'child.unref();'}
`;
}

async function assertKilled(root: string): Promise<void> {
  const processIds = await startedTree(path.join(root, 'ids.json'));
  await waitFor({ what: 'the tree to end', read: () => processIds.some(alive), until: (running) => !running });
  assert.equal(existsSync(path.join(root, 'asked')), false, 'killed outright, never asked');
}

test('a command past its time limit is killed outright with everything it started', posix, async (context) => {
  const root = site(context, tree('stays', 'inherit'));
  lower(context, PUBLISH_LIMITS, 'commandTimeoutMs', 3_000);
  await assert.rejects(runPublishCommand(root, command), /time limit/);
  await assertKilled(root);
});

test('a command that ended while its helper still held the output runs out of time', posix, async (context) => {
  const root = site(context, tree('exits', 'inherit'));
  lower(context, PUBLISH_LIMITS, 'commandTimeoutMs', 3_000);
  await assert.rejects(runPublishCommand(root, command), /time limit/);
  await assertKilled(root);
});

// An upload a deploy script leaves running: the command is done when it is, not when the script exits. The upload takes
// longer than a git command waits for held output.
test('a script that exits while its background child still works is not done until the child ends', posix, async (context) => {
  const upload = `setTimeout(() => process.stdout.write('uploaded'), 3000);`;
  const root = site(context, `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(upload)}], { stdio: 'inherit' }).unref();`);
  assert.equal(await runPublishCommandOutput(root, command), 'uploaded');
});

test('a helper that let go of the output is left running after the command succeeds', posix, async (context) => {
  const root = site(context, tree('exits', 'ignore'));
  await runPublishCommand(root, command);
  const [, helper] = await startedTree(path.join(root, 'ids.json'));
  assert.ok(helper !== undefined);
  context.onTestFinished(() => {
    if (alive(helper)) {
      process.kill(helper, 'SIGKILL');
    }
  });
  assert.equal(alive(helper), true);
});

test('output kept as an answer past what one string holds stops the command; dropped output does not', posix, async (context) => {
  const root = site(context, `process.stdout.write('x'.repeat(4096));`);
  lower(context, PLATFORM_LIMITS, 'stringUnitsMax', 1_024);
  await assert.rejects(runPublishCommandOutput(root, command), /output limit/);
  await runPublishCommand(root, command);
});

test('closing the project does not end a publish command', posix, async (context) => {
  const root = site(
    context,
    `const fs = require('node:fs'); fs.writeFileSync('started', '');
const wait = setInterval(() => { if (fs.existsSync('go')) { clearInterval(wait); process.stdout.write('finished'); } }, 20);`,
  );
  const running = runPublishCommandOutput(root, command);
  await waitFor({ what: 'the command to start', read: () => existsSync(path.join(root, 'started')), until: (started) => started });
  await stopAllProcesses();
  writeFileSync(path.join(root, 'go'), '');
  assert.equal(await running, 'finished');
});

test('a Netlify deploy that does not end runs out of time', async (context) => {
  const root = site(context);
  rmSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{"name":"site","dependencies":{"astro":"^5.0.0"}}');
  mkdirSync(path.join(root, 'dist'));
  writeFileSync(path.join(root, 'dist', 'index.html'), '<h1>Built</h1>');
  const cli = installFakeNetlify(root, { deploy: 'hang' });
  lower(context, PUBLISH_LIMITS, 'commandTimeoutMs', 5_000);
  const hosting = { provider: 'netlify', siteId: FAKE_SITE.id } as const;
  await assert.rejects(deployHosting(root, { ...DEFAULT_PUBLISH_CONFIG, hosting }), /time limit/);
  assert.equal(cli.calls().at(-1)?.argv[0], 'deploy');
});
