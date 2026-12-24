// Goal: a project's GitHub account survives unrelated global CLI account changes.
// Method: intercept the credential lookup, inspect child-only environment overrides, and reject
// malformed credentials without exposing their contents to callers.
import { execFileSync, type ExecFileOptions } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test, vi } from 'vite-plus/test';
import nodeTools from '#dist/electron/lib/nodeTools.js';
import { publishingGitEnvironment, publishingGitRemote } from '#dist/electron/project/publishGitHub.js';
import { DescribedError } from '#dist/shared/properties/describedError.js';
import { DEFAULT_PUBLISH_CONFIG } from '#dist/shared/properties/publishConfig.js';

test('account lookup never changes global credentials', async () => {
  const previous = process.env['GH_TOKEN'];
  const calls: unknown[] = [];
  vi.spyOn(nodeTools, 'run').mockImplementation(async (command: string, argumentsList: readonly string[], root: string, options?: ExecFileOptions) => {
    calls.push({ command, argumentsList, root });
    assert.equal(options?.env?.['GH_TOKEN'], undefined);
    assert.equal(options?.env?.['GITHUB_TOKEN'], undefined);
    return { stdout: 'gho_testcredential123\n', stderr: '' };
  });
  const environment = await publishingGitEnvironment('/project', {
    ...DEFAULT_PUBLISH_CONFIG,
    githubAccount: 'project-owner',
  });
  assert.deepEqual(calls, [
    {
      command: 'gh',
      argumentsList: ['auth', 'token', '--hostname', 'github.com', '--user', 'project-owner'],
      root: '/project',
    },
  ]);
  assert.equal(environment['GH_TOKEN'], 'gho_testcredential123');
  assert.equal(environment['GIT_CONFIG_VALUE_1'], '!gh auth git-credential');
  assert.equal(environment['GIT_CONFIG_VALUE_2'], 'git@github.com:');
  assert.equal(process.env['GH_TOKEN'], previous);
});

test('missing and malformed credentials fail before git is launched', async () => {
  vi.spyOn(nodeTools, 'run').mockImplementation(async () => ({ stdout: 'token\ninjected', stderr: '' }));
  await assert.rejects(
    publishingGitEnvironment('/project', {
      ...DEFAULT_PUBLISH_CONFIG,
      githubAccount: 'project-owner',
    }),
    /invalid credential/,
  );
  vi.restoreAllMocks();
  vi.spyOn(nodeTools, 'run').mockImplementation(async () => {
    throw new Error('secret-value');
  });
  await assert.rejects(
    publishingGitEnvironment('/project', {
      ...DEFAULT_PUBLISH_CONFIG,
      githubAccount: 'project-owner',
    }),
    /Sign in once.*project-owner/,
  );
});

test('a failed git command is thrown as its sentence alone, with no code of its own', async (context) => {
  nodeTools.setToolPathHome(os.homedir());
  const root = await mkdtemp(path.join(os.tmpdir(), 'stacki-publish-origin-'));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  await assert.rejects(publishingGitRemote(root, DEFAULT_PUBLISH_CONFIG), (error: unknown) => {
    assert.ok(error instanceof DescribedError);
    assert.deepEqual(Object.keys(error.problem).sort(), ['message', 'messageRef']);
    return true;
  });
});
