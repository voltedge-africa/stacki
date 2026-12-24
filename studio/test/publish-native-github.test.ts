// Goal: a review reaches GitHub as a branch and a pull request without moving the published branch, the repository
// access passes each grant on as it was, and the server-held repository access says what the server said.
// Method: real Git captures and a local bare remote redirected through the capture's own Git config; GitHub's REST
// API and Studio's server are stood in for by `fetch`.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { capturePublishSource } from '../src/features/publishing/publishSource';
import { publishGit } from '../src/features/publishing/publishGit';
import { published } from '../src/features/publishing/publishFailure';
import { nativeReview } from '../src/features/github/nativeReview';
import { NativeRepository } from '../src/features/github/nativeRepository';
import { RemoteRepository } from '../src/features/github/remoteRepository';

const connection = { repository: 'owner/site', branch: 'main', token: 'never-log-this-token' };

function run(cwd: string, args: readonly string[]): string {
  const environment = {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    HOME: cwd,
    TMPDIR: process.env['TMPDIR'],
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
  };
  return execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: environment }).trim();
}

async function fixture(context: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-review-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote.git');
  const site = path.join(root, 'site');
  await mkdir(path.join(site, 'src'), { recursive: true });
  await writeFile(path.join(site, 'src/index.astro'), 'original');
  await writeFile(path.join(site, 'package.json'), '{}');
  run(site, ['init', '--initial-branch=main']);
  run(site, ['add', '.']);
  run(site, ['commit', '-m', 'Initial']);
  run(root, ['clone', '--bare', site, remote]);
  run(root, ['--git-dir=' + remote, 'config', 'uploadpack.allowFilter', 'true']);
  const head = run(site, ['rev-parse', 'HEAD']);
  let captures = 0;
  const capture = async () => {
    captures += 1;
    const source = published(await capturePublishSource(site, path.join(root, `capture-${captures}`)));
    const redirect = 'url.' + pathToFileURL(remote).href + '.insteadOf';
    published(await publishGit(source.git, ['config', redirect, 'https://github.com/owner/site.git']));
    return source;
  };
  const refs = () => run(remote, ['for-each-ref', '--format=%(refname) %(objectname)']);
  return { root, site, remote, head, capture, refs };
}

/** GitHub's pull request list and creation, and how often one was opened. */
function github(context: TestContext) {
  const opened: string[] = [];
  const previous = globalThis.fetch;
  const fake: typeof fetch = async (input, options) => {
    const url = String(input);
    assert.ok(url.startsWith('https://api.github.com/repos/owner/site/pulls'), url);
    if (options?.method === 'POST') {
      opened.push(url);
      return Response.json({ state: 'open', html_url: 'https://github.com/owner/site/pull/1' });
    }
    return Response.json(opened.length === 0 ? [] : [{ state: 'open', html_url: 'https://github.com/owner/site/pull/1' }]);
  };
  globalThis.fetch = fake;
  context.after(() => {
    globalThis.fetch = previous;
  });
  return opened;
}

test('a review pushes its own branch, opens one request and leaves the published branch', async (context) => {
  const state = await fixture(context);
  const opened = github(context);
  await writeFile(path.join(state.site, 'src/index.astro'), 'proposed');
  const first = published(await nativeReview(await state.capture(), state.head, connection, { behind: 'refused' }));
  assert.equal(run(state.remote, ['rev-parse', 'main']), state.head);
  assert.equal(run(state.remote, ['show', first.branch + ':src/index.astro']), 'proposed');
  const again = published(await nativeReview(await state.capture(), state.head, connection, { behind: 'refused' }));
  assert.equal(again.sha, first.sha);
  assert.equal(opened.length, 1);
});

test('a review with nothing to submit, or behind GitHub, pushes and opens nothing', async (context) => {
  const state = await fixture(context);
  const opened = github(context);
  const before = state.refs();
  const empty = await nativeReview(await state.capture(), state.head, connection, { behind: 'refused' });
  assert.ok(!empty.ok);
  assert.equal(empty.error.code, 'review-empty');
  await writeFile(path.join(state.site, 'src/index.astro'), 'proposed');
  const behind = await nativeReview(await state.capture(), 'a'.repeat(40), connection, { behind: 'refused' });
  assert.ok(!behind.ok);
  assert.equal(behind.error.code, 'github_changed');
  assert.equal(state.refs(), before);
  assert.equal(opened.length, 0);
});

test('a repository grant that is refused or cannot be had is passed on, and a commit publishes with it', async (context) => {
  const state = await fixture(context);
  await writeFile(path.join(state.site, 'src/index.astro'), 'committed');
  const source = await state.capture();
  const refusal = { ok: false, error: { code: 'publish', message: 'No access.' } } as const;
  const stand = (publishConnection: () => Promise<unknown>) => {
    const access = new RemoteRepository('http://unused.invalid', 'token');
    Object.assign(access, { publishConnection, reviewConnection: publishConnection });
    return new NativeRepository(access);
  };
  const refused = stand(async () => refusal);
  assert.deepEqual(await refused.commit(source, state.head), refusal);
  assert.deepEqual(await refused.review(source, state.head, { behind: 'refused' }), refusal);
  assert.deepEqual(await refused.historyConnection(), refusal);
  const broken = stand(async () => {
    throw new Error('The server is away.');
  });
  const unavailable = await broken.commit(source, state.head);
  assert.ok(!unavailable.ok);
  assert.equal(unavailable.error.message, 'The server is away.');
  const granted = stand(async () => ({ ok: true, value: connection }));
  const receipt = published(await granted.commit(source, state.head));
  assert.equal(run(state.remote, ['rev-parse', 'main']), receipt.sha);
});

test('the server-held repository asks Studio’s server and says what it said', async (context) => {
  const asked: { readonly url: string; readonly token: unknown; readonly body: unknown }[] = [];
  const previous = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = previous;
  });
  let reply = () => Response.json({ sha: 'b'.repeat(40), files: [{ file: 'src/index.astro', before: 'old', after: null }] });
  const fake: typeof fetch = async (input, options) => {
    const headers = new Headers(options?.headers);
    asked.push({ url: String(input), token: headers.get('x-studio-token'), body: JSON.parse(String(options?.body)) });
    return reply();
  };
  globalThis.fetch = fake;
  const repository = new RemoteRepository('https://studio.invalid', 'container-token');
  assert.deepEqual(await repository.incoming('a'.repeat(40)), {
    sha: 'b'.repeat(40),
    files: [{ file: 'src/index.astro', before: 'old', after: null }],
  });
  assert.deepEqual(asked[0], { url: 'https://studio.invalid/studio/internal/incoming', token: 'container-token', body: { base: 'a'.repeat(40) } });
  reply = () => Response.json(connection);
  assert.deepEqual(await repository.publishConnection(), { ok: true, value: connection });
  assert.equal(asked[1]?.url, 'https://studio.invalid/studio/internal/publish-connection');
  reply = () => Response.json({ error: 'GitHub said no.' }, { status: 502 });
  await assert.rejects(repository.acceptBase('c'.repeat(40)), { message: 'GitHub said no.' });
  await assert.rejects(repository.reviewConnection(), { message: 'GitHub said no.' });
});
