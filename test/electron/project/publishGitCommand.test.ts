// Goal: a failed git command while publishing says what to do next (sign in, get online, pull first) instead of "command failed",
// and never carries git's own words, which may hold a credential. Method: run the real `runPublishGit` against real git in a
// temporary repository, with a stand-in command (a git alias that prints what a remote would print) for each failure.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vite-plus/test';
// The main process is tested as built: its modules import each other by their compiled names.
import { setToolPathHome } from '#dist/electron/lib/nodeTools.js';
import { runPublishGit } from '#dist/electron/project/publishGitCommand.js';

setToolPathHome(os.homedir());

const SECRET = 'ghp_0123456789secret';

async function failureFor(printed: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'webstudio-publish-git-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    execFileSync('git', ['config', 'alias.refuse', `!echo "${printed} https://x:${SECRET}@example.invalid" >&2; exit 128`], { cwd: root });
    const result = await runPublishGit(root, ['refuse']);
    assert.ok(!result.ok, 'The command fails');
    return result.error;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a recognised failure is explained, and an unrecognised one is named by its operation alone', async () => {
  const cases = [
    ['fatal: Authentication failed for', 'git.error.authFailed'],
    ['fatal: Could not resolve host:', 'git.error.offline'],
    ['! [rejected] main -> main (fetch first)', 'git.error.pushRejected'],
    ['error: something nobody has seen', 'error.publish.commandFailed'],
    // A refused token is a sign-in problem, though git also says "unable to access".
    ["remote: Permission to owner/site.git denied to someone. fatal: unable to access 'x': The requested URL returned error: 403", 'git.error.authFailed'],
    // A protected branch: pulling would not help, so it is not "pull first".
    ['! [remote rejected] main -> main (protected branch hook declined) error: failed to push some refs to', 'error.publish.commandFailed'],
  ] as const;
  for (const [printed, key] of cases) {
    const error = await failureFor(printed);
    assert.equal(error.messageRef?.key, key, printed);
    assert.equal(error.exitCode, 128);
    assert.ok(!JSON.stringify(error).includes(SECRET), 'No credential reaches the interface');
  }
});

test("a commit is explained only by what concerns committing, never by its hooks' words", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'webstudio-publish-commit-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    execFileSync('git', ['config', 'core.hooksPath', '.hooks'], { cwd: root });
    await mkdir(path.join(root, '.hooks'));
    // A hook whose output reads like a network failure and a branch clash.
    const hook = path.join(root, '.hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\necho "Connection refused; branch already exists" >&2\nexit 1\n');
    await chmod(hook, 0o755);
    const result = await runPublishGit(root, ['commit', '--allow-empty', '--message', 'x']);
    assert.ok(!result.ok, 'The hook refuses the commit');
    assert.equal(result.error.messageRef?.key, 'error.publish.commandFailed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a commit with no name or email says so', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'webstudio-publish-identity-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    // Git would otherwise guess an identity from the computer's account.
    execFileSync('git', ['config', 'user.useConfigOnly', 'true'], { cwd: root });
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
    for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) {
      delete env[name];
    }
    const result = await runPublishGit(root, ['commit', '--allow-empty', '--message', 'x'], { env });
    assert.ok(!result.ok, 'Git refuses to commit');
    assert.equal(result.error.messageRef?.key, 'git.error.identityMissing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
