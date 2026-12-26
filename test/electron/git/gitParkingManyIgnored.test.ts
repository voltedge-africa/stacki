// Goal: a project with very many ignored files still switches branches. Webstudio
// never caps user content, so neither their number nor the size of the local
// exclude file they produce may stop a switch.
// Method: a real temporary repository whose feature branch ignores more than
// 4096 top-level files, with names long enough that their exclusions pass a
// megabyte. main does not ignore them, so only the local exclusions keep the
// parking from carrying them off. Switch with the production helpers, twice.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { switchBranch } from '#dist/electron/git/gitBranches.js';
import { parkBranch, unparkBranch } from '#dist/electron/git/gitParking.js';
import { git, setToolPathHome } from '#dist/electron/lib/nodeTools.js';

setToolPathHome(os.homedir());

const IGNORED_COUNT = 5000;

function fixture(context: TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-many-ignored-'));
  context.onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' });
  run('init', '--initial-branch=main');
  run('config', 'user.name', 'Test');
  run('config', 'user.email', 'test@example.com');
  run('config', 'commit.gpgsign', 'false');
  run('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(directory, 'page.txt'), 'committed\n');
  run('add', 'page.txt');
  run('commit', '--message', 'base');
  run('switch', '--create', 'feature');
  fs.writeFileSync(path.join(directory, '.gitignore'), '*.cache\n');
  run('add', '.gitignore');
  run('commit', '--message', 'ignore generated files');
  return directory;
}

test('More ignored files than any fixed cap are preserved across a branch switch', async (context) => {
  const directory = fixture(context);
  const names = Array.from({ length: IGNORED_COUNT }, (_, index) => `${'generated'.repeat(24)}-${index}.cache`);
  for (const name of names) {
    fs.writeFileSync(path.join(directory, name), '');
  }
  fs.writeFileSync(path.join(directory, 'page.txt'), 'draft\n');
  const change = (branch: string) =>
    switchBranch(git, {
      projectPath: directory,
      branch,
      park: (from) => parkBranch(directory, from),
      unpark: (from) => unparkBranch(directory, from),
    });

  const away = await change('main');
  assert.equal(away.ok, true);
  assert.equal((await git(directory, ['status', '--porcelain'])).stdout, '');
  const back = await change('feature');
  assert.equal(back.ok, true);
  assert.equal((await unparkBranch(directory, 'feature')).restored, true);
  assert.equal(fs.readFileSync(path.join(directory, 'page.txt'), 'utf8'), 'draft\n');
  // Parking again finds every exclusion already there and adds none.
  assert.equal(await parkBranch(directory, 'feature'), true);

  assert.ok(names.every((name) => fs.existsSync(path.join(directory, name))));
  const lines = fs.readFileSync(path.join(directory, '.git', 'info', 'exclude'), 'utf8').split('\n');
  const written = lines.filter((line) => line.endsWith('.cache'));
  assert.equal(written.length, IGNORED_COUNT);
  assert.deepEqual(new Set(written), new Set(names.map((name) => `/${name}`)));
});
