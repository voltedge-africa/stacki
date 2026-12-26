// Goal: the release scripts can only make the writes a release needs (the bump commit, the tag,
// one atomic push of main and the tag, the named workflow dispatches and one rerun), and every
// dangerous variant is refused: hook skips, forces, deletions, extra refs, other workflows.
// Methodology: writeViolation is pure; each allowed request is checked once, then each forbidden
// variant of it, so a loosened rule fails here. The system runner's assertion is pinned too.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { systemWriteRunner, writeViolation, type WriteRequest } from '../../../scripts/release/releaseWrite.mts';

const SHA = 'c'.repeat(40);
const git = (...argumentsList: string[]): WriteRequest => ({ command: 'git', argumentsList, output: 'capture' });
const gh = (...argumentsList: string[]): WriteRequest => ({ command: 'gh', argumentsList, output: 'capture' });

test('the writes a release makes are allowed', () => {
  const allowed = [
    git('add', '--', 'package.json', 'docs/releases.md'),
    git('commit', '-m', 'chore(release): version 1.4.4', '-m', 'body'),
    git('tag', 'v1.4.4', SHA),
    git('push', '--atomic', 'origin', `${SHA}:refs/heads/main`, 'refs/tags/v1.4.4:refs/tags/v1.4.4'),
    git('-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '--atomic', 'origin', 'refs/tags/v1.4.4:refs/tags/v1.4.4'),
    gh('workflow', 'run', 'publish-create-webstudio.yml', '--repo', 'voltedge-africa/webstudio', '--ref', 'v1.4.4'),
    gh('workflow', 'run', 'release-post.yml', '--repo', 'voltedge-africa/webstudio', '--ref', 'main', '-f', 'release_run_id=12'),
    gh('workflow', 'run', 'deploy.yml', '--repo', 'voltedge-africa/webstudio-marketing-site', '--ref', 'main'),
    gh('run', 'rerun', '123', '--failed', '--repo', 'voltedge-africa/webstudio'),
  ];
  for (const request of allowed) {
    assert.equal(writeViolation(request), undefined, request.argumentsList.join(' '));
  }
});

test('hook skips, forces, deletions, history rewrites and stray paths are refused', () => {
  const refused = [
    git('push', '--atomic', 'origin', `${SHA}:refs/heads/main`, '--no-verify'),
    git('push', '--atomic', '--force', 'origin', `${SHA}:refs/heads/main`),
    git('push', '--atomic', 'origin', `+${SHA}:refs/heads/main`),
    git('push', '--atomic', 'origin', ':refs/tags/v1.4.3'),
    git('push', 'origin', `${SHA}:refs/heads/main`),
    git('push', '--atomic', 'origin', 'HEAD:refs/heads/other'),
    git('push', '--atomic', 'origin', 'refs/tags/v1.4.3:refs/tags/v1.4.4'),
    git('push', '--atomic', 'origin', 'refs/tags/v1.4.4:refs/tags/v1.4.4', 'refs/tags/v1.4.5:refs/tags/v1.4.5', `${SHA}:refs/heads/main`),
    git('push', '--atomic', 'origin', '--delete', 'refs/tags/v1.4.3'),
    git('commit', '-n', '-m', 's', '-m', 'b'),
    git('commit', '--amend', '-m', 's', '-m', 'b'),
    git('commit', '-a', '-m', 's', '-m', 'b'),
    git('commit', '-m', 's'),
    git('tag', '-f', 'v1.4.3', SHA),
    git('tag', '-d', 'v1.4.3'),
    git('tag', 'latest', SHA),
    git('tag', 'v1.4.4', 'HEAD'),
    git('add', '--', 'src/app.ts'),
    git('add', 'package.json'),
    git('add', '--'),
    git('reset', '--hard'),
    git(),
    gh('workflow', 'run', 'release.yml', '--repo', 'voltedge-africa/webstudio'),
    gh('workflow', 'run', 'deploy.yml', '--repo', 'voltedge-africa/webstudio'),
    gh('workflow', 'run', 'publish-create-webstudio.yml'),
    gh('run', 'rerun', '123', '--repo', 'voltedge-africa/webstudio'),
    gh('run', 'rerun', '123', '--failed', '--repo', 'someone/else'),
    gh('release', 'delete', 'v1.4.3'),
  ];
  for (const request of refused) {
    assert.notEqual(writeViolation(request), undefined, request.argumentsList.join(' '));
  }
});

test('the system runner crashes on a refused write instead of running it', () => {
  const runner = systemWriteRunner({});
  assert.throws(() => runner(git('push', '--atomic', '--force', 'origin', `${SHA}:refs/heads/main`)), /^Error: Assertion failed: release writes are allowlisted: git: --force is never allowed$/);
});

test('the remote bump writes: git-data creations from its own folder, main fast-forward only, a tag only created', () => {
  const folder = ['', 'tmp', 'webstudio-release-bump-Ab12Cd'].join('/');
  const windowsFolder = 'C:\\Users\\runner\\AppData\\Local\\Temp\\webstudio-release-bump-Zz9yX8';
  const allowed = [
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/blobs', '--input', `${folder}/blobs.json`),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/trees', '--input', `${folder}/trees.json`),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/commits', '--input', `${windowsFolder}\\commits.json`),
    gh('api', '--method', 'PATCH', 'repos/voltedge-africa/webstudio/git/refs/heads/main', '-f', `sha=${SHA}`, '-F', 'force=false'),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/refs', '-f', 'ref=refs/tags/v1.4.8', '-f', `sha=${SHA}`),
  ];
  for (const request of allowed) {
    assert.equal(writeViolation(request), undefined, request.argumentsList.join(' '));
  }
  const refused = [
    gh('api', '--method', 'PATCH', 'repos/voltedge-africa/webstudio/git/refs/heads/main', '-f', `sha=${SHA}`, '-F', 'force=true'),
    gh('api', '--method', 'PATCH', 'repos/voltedge-africa/webstudio/git/refs/heads/main', '-f', `sha=${SHA}`),
    gh('api', '--method', 'PATCH', 'repos/voltedge-africa/webstudio/git/refs/tags/v1.4.8', '-f', `sha=${SHA}`, '-F', 'force=false'),
    gh('api', '--method', 'DELETE', 'repos/voltedge-africa/webstudio/git/refs/tags/v1.4.8'),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/refs', '-f', 'ref=refs/heads/other', '-f', `sha=${SHA}`),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/refs', '-f', 'ref=refs/tags/v1.4.8', '-f', 'sha=abc'),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/blobs', '--input', `${folder}/trees.json`),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/git/blobs', '--input', '/home/someone/blobs.json'),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/other/git/blobs', '--input', `${folder}/blobs.json`),
    gh('api', '--method', 'POST', 'repos/voltedge-africa/webstudio/releases', '--input', `${folder}/blobs.json`),
    gh('api', 'repos/voltedge-africa/webstudio/git/refs/heads/main', '-X', 'PATCH'),
    gh('workflow', 'run', 'release.yml', '--repo', 'voltedge-africa/webstudio', '--ref', 'main', '-f', 'tag=v1.4.8'),
  ];
  for (const request of refused) {
    assert.notEqual(writeViolation(request), undefined, request.argumentsList.join(' '));
  }
});
