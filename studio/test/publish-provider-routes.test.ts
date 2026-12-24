// Goal: the publishing routes Studio runs for the Publish settings answer as before: their methods, what a hosted
// Studio (one bound to a repository by its server) refuses, and what a local one answers without reaching a provider.
// Method: each route behind a real HTTP server on this computer. Only answers that start no provider CLI are asked
// for, on an empty site folder.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { accountRoute } from '../src/features/publishing/accountRoutes';
import { discoveryRoute } from '../src/features/publishing/discoveryRoutes';
import { repositoryRoute } from '../src/features/publishing/repositoryRoutes';
import { netlifySiteRoute } from '../src/features/publishing/netlifySiteRoutes';
import { workerRoute } from '../src/features/publishing/workerRoutes';

type Route = (root: string, request: IncomingMessage, response: ServerResponse, pathname: string, readBody: () => Promise<string>) => Promise<boolean>;

async function serve(context: TestContext, route: Route, pathname: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-routes-'));
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    const readBody = () =>
      new Promise<string>((resolve) => {
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
    route(root, request, response, pathname, readBody).then(
      (handled) => {
        if (!handled) {
          response.writeHead(404);
          response.end();
        }
      },
      () => {
        response.writeHead(500);
        response.end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const url = `http://127.0.0.1:${address.port}${pathname}`;
  return async (body: unknown, method = 'POST') => {
    const response = await fetch(url, { method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    const answer: unknown = text === '' ? undefined : JSON.parse(text);
    return { status: response.status, cache: response.headers.get('cache-control'), answer };
  };
}

function managed(context: TestContext, repository: string | undefined): void {
  const previous = process.env['GITHUB_REPOSITORY'];
  const set = (value: string | undefined) => {
    if (value === undefined) {
      delete process.env['GITHUB_REPOSITORY'];
    } else {
      process.env['GITHUB_REPOSITORY'] = value;
    }
  };
  set(repository);
  context.after(() => set(previous));
}

const session = { action: 'status', id: '00000000-0000-4000-8000-000000000000', provider: 'github' };
const worker = { accountId: 'account', project: 'my-site' };
const netlify = { team: 'acme', name: 'fresh-site' };

function failedKey(answer: unknown): unknown {
  assert.ok(typeof answer === 'object' && answer !== null && 'kind' in answer && 'messageRef' in answer);
  assert.equal(answer.kind, 'failed');
  const reference = answer.messageRef;
  assert.ok(typeof reference === 'object' && reference !== null && 'key' in reference);
  return reference.key;
}

test('each route answers only POST, and only its own path', async (context) => {
  const routes: readonly (readonly [Route, string])[] = [
    [accountRoute, '/studio/api/publish/account'],
    [discoveryRoute, '/studio/api/publish/discover'],
    [repositoryRoute, '/studio/api/publish/repository'],
    [netlifySiteRoute, '/studio/api/publish/netlify-site'],
    [workerRoute, '/studio/api/publish/worker'],
  ];
  for (const [route, pathname] of routes) {
    const ask = await serve(context, route, pathname);
    assert.equal((await ask(undefined, 'GET')).status, 405, pathname);
  }
});

test('a hosted Studio never changes the server’s sign-ins, sites or deploy setup', async (context) => {
  managed(context, 'owner/site');
  for (const [route, pathname, body] of [
    [accountRoute, '/studio/api/publish/account', session],
    [netlifySiteRoute, '/studio/api/publish/netlify-site', netlify],
    [workerRoute, '/studio/api/publish/worker', worker],
  ] as const) {
    const ask = await serve(context, route, pathname);
    const reply = await ask(body);
    assert.equal(reply.status, 200, pathname);
    assert.equal(reply.cache, 'no-store', pathname);
    assert.equal(failedKey(reply.answer), 'publish.studio.error.managedCredentials', pathname);
  }
});

test('a hosted Studio answers discovery and repository requests from its own binding', async (context) => {
  managed(context, 'owner/site');
  const discover = await serve(context, discoveryRoute, '/studio/api/publish/discover');
  assert.deepEqual((await discover({ provider: 'github', account: '' })).answer, {
    kind: 'ready',
    accounts: [{ id: 'owner', name: 'owner' }],
    projects: [],
  });
  const repository = await serve(context, repositoryRoute, '/studio/api/publish/repository');
  const listed = (await repository({ action: 'list', account: 'owner' })).answer;
  assert.ok(typeof listed === 'object' && listed !== null && 'ok' in listed && 'value' in listed);
  assert.equal(listed.ok, true);
  const connect = { action: 'connect', account: 'owner', repository: 'owner/other', revision: 'a'.repeat(64) };
  const refused = (await repository(connect)).answer;
  assert.ok(typeof refused === 'object' && refused !== null && 'ok' in refused);
  assert.equal(refused.ok, false);
});

test('a local Studio answers what needs no provider', async (context) => {
  managed(context, undefined);
  const account = await serve(context, accountRoute, '/studio/api/publish/account');
  assert.equal(failedKey((await account(session)).answer), 'publish.account.error.sessionEnded');
  const setup = await serve(context, workerRoute, '/studio/api/publish/worker');
  assert.equal(failedKey((await setup(worker)).answer), 'publish.worker.setup.notSite');
  const discover = await serve(context, discoveryRoute, '/studio/api/publish/discover');
  assert.deepEqual((await discover({ provider: 'linked', account: '' })).answer, { kind: 'ready', accounts: [], projects: [] });
  const create = await serve(context, netlifySiteRoute, '/studio/api/publish/netlify-site');
  assert.equal((await create({ team: 'acme', name: 'Not A Name' })).status, 500);
});
