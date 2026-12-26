// Goal: what a publish's git commands do around the program itself stays as it was: the environment they get, how a
// time limit is said, what happens to helpers git starts, and that closing the project never ends one.
// Method: the real `runPublishGit` against real git in a temporary repository, with git aliases standing in for the
// commands. An alias runs in a shell, so the cases that need one are skipped on Windows.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { MAIN_LIMITS } from '#dist/electron/lib/mainLimits.js';
import { setToolPathHome } from '#dist/electron/lib/nodeTools.js';
import { killAllProcessesNow, processesRunning, stopAllProcesses } from '#dist/electron/lib/processRunner.js';
import { runPublishGit } from '#dist/electron/project/publishGitCommand.js';
import { alive } from '../../helpers/processTree.ts';
import { waitFor } from '../../helpers/waitFor.mts';

setToolPathHome(os.homedir());

const posix = { skip: process.platform === 'win32' };

async function repository(context: TestContext, aliases: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'webstudio-publish-git-behaviour-'));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  for (const [name, script] of Object.entries(aliases)) {
    execFileSync('git', ['config', `alias.${name}`, `!${script}`], { cwd: root });
  }
  return root;
}

test("a command gets the caller's environment with git's own switches over it, and answers its output whole", posix, async (context) => {
  const root = await repository(context, { mark: 'printf "%s|%s|%s\\n\\n" "$MARK" "$LC_ALL" "$GIT_TERMINAL_PROMPT"' });
  const result = await runPublishGit(root, ['mark'], { env: { ...process.env, MARK: 'mine', LC_ALL: 'fr_FR.UTF-8', GIT_TERMINAL_PROMPT: '1' } });
  assert.deepEqual(result, { ok: true, value: 'mine|C|0\n\n' });
});

test('a command past its time limit is said to have taken too long', posix, async (context) => {
  const root = await repository(context, { slow: 'sleep 5' });
  const result = await runPublishGit(root, ['slow'], { timeout: 300 });
  assert.ok(!result.ok, 'The command does not finish');
  assert.equal(result.error.messageRef?.key, 'git.error.timedOut');
  assert.equal(result.error.exitCode, undefined);
});

test('a command that ended cleanly succeeds although a helper held its output past the limit', posix, async (context) => {
  const root = await repository(context, { held: 'sleep 5 & echo done' });
  const result = await runPublishGit(root, ['held'], { timeout: 1_000 });
  assert.deepEqual(result, { ok: true, value: 'done\n' });
});

test('a command that reads its input finds it at its end', posix, async (context) => {
  const root = await repository(context, { read: 'cat && echo done' });
  const result = await runPublishGit(root, ['read'], { timeout: 60_000 });
  assert.deepEqual(result, { ok: true, value: 'done\n' });
});

// A command that waited for the helper would settle only once the helper had ended, and find it gone.
test('a command does not wait its time limit for a helper that holds its output, and leaves it running', posix, async (context) => {
  const root = await repository(context, { helper: 'sleep 30 & echo $!' });
  const result = await runPublishGit(root, ['helper'], { timeout: 60_000 });
  assert.ok(result.ok, 'The command succeeds');
  const helper = Number(result.value.trim());
  context.onTestFinished(() => {
    if (alive(helper)) {
      process.kill(helper, 'SIGKILL');
    }
  });
  assert.ok(alive(helper), 'The helper is left running');
});

test('a helper that let go of the output is left running', posix, async (context) => {
  const root = await repository(context, { helper: 'sleep 30 >/dev/null 2>&1 & echo $!' });
  const result = await runPublishGit(root, ['helper']);
  assert.ok(result.ok, 'The command succeeds');
  const helper = Number(result.value.trim());
  context.onTestFinished(() => {
    if (alive(helper)) {
      process.kill(helper, 'SIGKILL');
    }
  });
  assert.ok(alive(helper), 'The helper outlives the command that started it');
});

test('a git that is not installed is named as such', async (context) => {
  const root = await repository(context);
  const result = await runPublishGit(root, ['status'], { env: { PATH: path.join(root, 'no-tools'), Path: path.join(root, 'no-tools') } });
  assert.ok(!result.ok, 'Nothing can start');
  assert.equal(result.error.messageRef?.key, 'git.error.notInstalled');
});

test('closing the project or relaunching never ends a publish command, and quitting does not wait for one', posix, async (context) => {
  const root = await repository(context, { held: 'echo > started; while [ ! -e go ]; do sleep 0.05; done; cat go' });
  const running = runPublishGit(root, ['held']);
  await waitFor({ what: 'the command to start', read: () => existsSync(path.join(root, 'started')), until: (started) => started });
  assert.equal(processesRunning(), 0, 'A quit has nothing to wait for');
  await stopAllProcesses();
  killAllProcessesNow();
  writeFileSync(path.join(root, 'go'), 'finished');
  assert.deepEqual(await running, { ok: true, value: readFileSync(path.join(root, 'go'), 'utf8') });
});

test('output past the limit in bytes is refused, however few characters it is', posix, async (context) => {
  // Ten thousand characters of three bytes each.
  const root = await repository(context, { big: "printf '€%.0s' $(seq 1 10000)" });
  const previous = MAIN_LIMITS.gitOutputBytesMax;
  Reflect.set(MAIN_LIMITS, 'gitOutputBytesMax', 20_000);
  context.onTestFinished(() => void Reflect.set(MAIN_LIMITS, 'gitOutputBytesMax', previous));
  const result = await runPublishGit(root, ['big']);
  assert.ok(!result.ok, 'The output is refused');
  assert.equal(result.error.messageRef?.key, 'git.error.outputTooLarge');
});
