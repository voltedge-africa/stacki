// Goal: the calls of the Apps API that need something outside Webstudio are made all the way: a sign-in from start to
// disconnect, a request to a declared host, a drag that drops into the page, and a pick answered in Webstudio's place.
// Method: launchWebstudio and test/fixtures/apps/api-tour with a provider and a host of the suite's own. Manifests take
// https host names only, so the server's `fetch` is pointed, for those two names alone, at an HTTP server on this
// computer that plays the provider (authorisation and token endpoints, PKCE checked) and the service. Nothing leaves
// the computer. In a tab the sign-in's new tab is recorded by a stand-in for `window.open`; the browser's part (following
// the provider's redirect to the loopback listener) is then done by the suite. In the shell's page the suite stops at
// the address handed to the system's browser, and finishes the sign-in the same way.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, vi, type TestContext } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const APP_FRAME = `document.querySelector('iframe[title="API tour"]')`;
/** Under the 5 MB a response of a third party's may be (shared/properties/appNet.ts), and far past one socket read. */
const LARGE_BYTES = 6 * 1024 * 1024;

const PAGE = `---
---
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture</title></head>
  <body style="margin: 0; font: 20px/30px sans-serif">
    <h1 class="headline" style="margin: 0; padding: 20px">Hello</h1>
    <img src="/before.png" alt="Before" style="width: 120px; height: 80px" />
    <section style="padding: 40px"><p>Words</p></section>
  </body>
</html>
`;

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
}

/** The provider and the service, on this computer, at a port of the system's choice. */
async function standIn(context: TestContext) {
  const challenges = new Map<string, string>();
  const asked: string[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    asked.push(url.pathname);
    const json = (body: unknown): void => void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/authorize') {
      const code = `code-${String(challenges.size)}`;
      challenges.set(code, url.searchParams.get('code_challenge') ?? '');
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      response.writeHead(302, { location: back.href }).end();
    } else if (url.pathname === '/token') {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(parts).toString());
        const challenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (challenges.get(form.get('code') ?? '') !== challenge) {
          response.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid_grant"}');
          return;
        }
        json({ access_token: 'token-from-the-stand-in', token_type: 'Bearer', expires_in: 3600, email: 'person@fixture.test' });
      });
    } else if (url.pathname === '/large') {
      response.writeHead(200, { 'content-type': 'text/plain' }).end('a'.repeat(LARGE_BYTES));
    } else {
      json({ signedWith: request.headers['authorization'] ?? 'nothing' });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const origin = `http://127.0.0.1:${String(address.port)}`;
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return url.hostname.endsWith('.fixture.test') ? real(new URL(`${url.pathname}${url.search}`, origin), init) : real(input, init);
  });
  context.onTestFinished(() => {
    vi.unstubAllGlobals();
    server.closeAllConnections();
    server.close();
  });
  return {
    asked,
    /** What a browser does with the sign-in's address: follows the provider back to Webstudio's loopback listener. */
    signIn: async (authorizeURL: string): Promise<void> => {
      const url = new URL(authorizeURL);
      const redirect = await real(new URL(`${url.pathname}${url.search}`, origin), { redirect: 'manual' });
      const done = await real(redirect.headers.get('location') ?? '');
      assert.equal(done.status, 200, await done.text());
    },
  };
}

function installApp(site: string): void {
  const app = path.join(site, '.webstudio', 'apps', 'api-tour');
  fs.cpSync(path.resolve('test/fixtures/apps/api-tour'), app, { recursive: true });
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(app, 'webstudio-app.json'), 'utf8'));
  assert.ok(typeof manifest === 'object' && manifest !== null);
  const changed = {
    ...manifest,
    settings: [{ id: 'client-id', label: 'Client ID', kind: 'text' }],
    network: [{ host: 'api.fixture.test', purpose: 'The suite’s own service' }],
    auth: [
      {
        id: 'local',
        label: 'Local provider',
        authorizeURL: 'https://auth.fixture.test/authorize',
        tokenURL: 'https://auth.fixture.test/token',
        scopes: ['read'],
        pkce: true,
        clientIdSetting: 'client-id',
      },
    ],
  };
  fs.writeFileSync(path.join(app, 'webstudio-app.json'), JSON.stringify(changed));
}

/** Opens the app from the Apps panel, and answers how to have it call a method. */
async function openApp(context: TestContext, client: 'tab' | 'shell') {
  const root = longTemporaryFolder('webstudio-apps-services-');
  const site = makeSite(root, { page: PAGE });
  installApp(site);
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    ...(client === 'shell' ? { client } : { questions: 'page', runAtStart: RECORD_NEW_TABS }),
  });
  const editor = editorPage(webstudio.page);
  const { page, until } = editor;
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(
    `(window.suiteReady = false, window.addEventListener('message', (event) => { window.suiteReady ||= event.data?.suiteAnswer?.id === 'ready'; }), true)`,
  );
  await page.evaluate(
    `([...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Apps')).click(), true)`,
  );
  await until('the app is listed', `document.querySelector('.apps-row-select') !== null`);
  await page.evaluate(`(document.querySelector('.apps-row-select').click(), true)`);
  await until('the app has run', `${APP_FRAME} !== null && window.suiteReady`);

  /** Sends the call and keeps its answer in the page; the caller waits for it when it is ready to. */
  const start = async (method: string, params: Readonly<Record<string, unknown>> = {}): Promise<() => Promise<unknown>> => {
    const id = `call-${String(Math.random()).slice(2)}`;
    await page.evaluate(`(() => {
      window.suiteAnswers ??= {};
      window.addEventListener('message', (event) => {
        if (event.data?.suiteAnswer?.id === '${id}') { window.suiteAnswers['${id}'] = event.data.suiteAnswer; }
      });
      ${APP_FRAME}.contentWindow.postMessage({ suiteCall: { id: '${id}', method: ${JSON.stringify(method)}, params: ${JSON.stringify(params)} } }, '*');
      return true;
    })()`);
    return async () => {
      await until(`${method} answers`, `window.suiteAnswers['${id}'] !== undefined`);
      return page.evaluate(`window.suiteAnswers['${id}']`);
    };
  };
  const value = async (method: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> => {
    const answer = await (await start(method, params))();
    assert.equal(field(answer, 'ok'), true, `${method}: ${JSON.stringify(answer)}`);
    return field(answer, 'value');
  };
  return { webstudio, editor, site, start, value };
}

/** A new tab, as far as this page can see it: where it was sent. */
const RECORD_NEW_TABS = `window.suiteTabs = []; window.open = () => ({ opener: window, location: { set href(address) { window.suiteTabs.push(address); } } });`;

test.for(['tab', 'shell'] as const)('in a %s an app signs in, asks its host with the token and signs out', async (client, context) => {
  const provider = await standIn(context);
  const { webstudio, editor, site, start, value } = await openApp(context, client);
  await webstudio.invoke('apps:writeSettings', { projectPath: site, id: 'api-tour', values: { 'client-id': 'the-client' } });

  assert.deepEqual(await value('auth.status'), [{ provider: 'local', connected: false }]);
  const connected = await start('auth.connect', { provider: 'local' });
  const address = await waitFor({
    what: client === 'tab' ? 'a new tab is opened on the provider' : 'the address is handed to the system’s browser',
    read: async () => (client === 'tab' ? String(await editor.page.evaluate(`window.suiteTabs[0] ?? ''`)) : (webstudio.calls().opened.at(-1) ?? '')),
    until: (opened) => opened.startsWith('https://auth.fixture.test/authorize?'),
  });
  assert.equal(new URL(address).searchParams.get('client_id'), 'the-client');
  await provider.signIn(address);
  assert.equal(field(field(await connected(), 'value'), 'account'), 'person@fixture.test');
  assert.equal(field(await value('auth.token', { provider: 'local' }), 'accessToken'), 'token-from-the-stand-in');

  const signed = await value('net.fetch', { url: 'https://api.fixture.test/who', auth: 'local' });
  assert.equal(field(signed, 'body'), '{"signedWith":"Bearer token-from-the-stand-in"}');
  const large = await value('net.fetch', { url: 'https://api.fixture.test/large' });
  assert.equal(String(field(large, 'body')).length, LARGE_BYTES, 'the whole body arrives');
  const refused = await (await start('net.fetch', { url: 'https://elsewhere.fixture.test/' }))();
  assert.match(String(field(refused, 'message')), /not declared/);

  assert.deepEqual(await value('auth.disconnect', { provider: 'local' }), { applied: true });
  assert.deepEqual(await value('auth.status'), [{ provider: 'local', connected: false }]);
  const signedOut = await (await start('auth.token', { provider: 'local' }))();
  assert.equal(field(signedOut, 'ok'), false, JSON.stringify(signedOut));
  await webstudio.close();
});

test.for(['tab', 'shell'] as const)('in a %s an app drops an element into the page and answers an asset pick', async (client, context) => {
  const { webstudio, editor, site, value } = await openApp(context, client);
  const { page, until } = editor;
  const source = (): string => fs.readFileSync(path.join(site, 'src', 'pages', 'index.astro'), 'utf8');

  // The pointer is told in the app's own pixels: from the app's frame to the middle of the section on the canvas.
  const canvas = await webstudio.frame();
  await canvas.waitUntil('the site is drawn', `document.querySelector('section') !== null`);
  const within: unknown = await canvas.evaluate(
    `(() => { const box = document.querySelector('section').getBoundingClientRect(); return { x: box.left + 20, y: box.top + 20 }; })()`,
  );
  const offset: unknown = await page.evaluate(
    `(() => { const app = ${APP_FRAME}.getBoundingClientRect(); const site = document.querySelector('.frame-sized iframe').getBoundingClientRect(); return { x: site.left - app.left, y: site.top - app.top, scale: site.width / document.querySelector('.frame-sized iframe').clientWidth }; })()`,
  );
  const at = {
    x: Number(field(offset, 'x')) + Number(field(within, 'x')) * Number(field(offset, 'scale')),
    y: Number(field(offset, 'y')) + Number(field(within, 'y')) * Number(field(offset, 'scale')),
  };
  await value('canvas.startInsertDrag', { kind: 'element', tag: 'blockquote' });
  await waitFor({
    what: 'the place under the pointer takes the drop',
    read: () => value('canvas.insertDrag', { phase: 'move', ...at }),
    until: (answer) => field(answer, 'over') === true,
  });
  assert.equal(field(await value('canvas.insertDrag', { phase: 'drop', ...at }), 'applied'), true);
  await waitFor({ what: 'the element is in the file', read: async () => source(), until: (text) => text.includes('<blockquote') });

  assert.deepEqual(await value('suite.answerPick', { url: 'https://images.fixture.test/picked.png' }), { owner: true });
  // Selected as an app selects: the image is found in the page's tree.
  const waiting = [field(await value('page.get'), 'nodes')].flat();
  for (let node = waiting.shift(); node !== undefined; node = waiting.shift()) {
    if (field(node, 'name') === 'img') {
      await value('selection.set', { nodeId: field(node, 'id') });
    }
    waiting.push(...[field(node, 'children') ?? []].flat());
  }
  await value('panels.openRight', { panel: 'settings' });
  const choose = `[...document.querySelectorAll('button')].find((button) => /choose/i.test(button.textContent + (button.getAttribute('aria-label') ?? '')))`;
  await until('the image’s source can be chosen', `${choose} !== undefined`);
  await page.evaluate(`(${choose}.click(), true)`);
  await waitFor({ what: 'the pick is in the file', read: async () => source(), until: (text) => text.includes('/picked.png') });
  await webstudio.close();
});
