#!/usr/bin/env node
// A stand-in for Webstudio's server: the smallest program that keeps the contract in desktop/README.md ("What the server
// must do"). The tests and the smoke test start it, and it shows how the real server uses `startShellSession`.
//
// It writes what happens to it as JSON lines on standard output, which the launcher sends to `logs/server.log`.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import { formatReadyLine, HAND_OFF_ROUTE, parseLaunchRequest } from '../bridge/launchProtocol.ts';
import { startShellSession } from '../bridge/shellSession.ts';

const oneTimeToken = randomBytes(32).toString('hex');
const handOffToken = randomBytes(32).toString('hex');
const report = (what: string, detail: unknown = undefined): void => console.log(JSON.stringify({ stub: what, detail }));

const PAGE = `<!doctype html><title>Webstudio</title><style>html { background: #111111; color: #f5f5f5 }</style><h1>Stub</h1>
<script>
  // Two tasks after the content is in the page, which is what a hidden window can promise: it draws no frames.
  setTimeout(() => fetch('/first-frame', { method: 'POST' }));
  requestAnimationFrame(() => requestAnimationFrame(() => fetch('/shown', { method: 'POST' })));
</script>`;

const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
  switch (pathname) {
    case '/':
      report('page');
      response.setHeader('Content-Type', 'text/html; charset=utf-8').end(PAGE);
      return;
    case '/first-frame':
      session.firstFrame();
      response.end();
      return;
    case '/shown':
      report('shown', { atMs: Date.now() });
      response.end();
      return;
    case '/window':
      // The smoke test's hand on the bridge: gives the window a title and bounds, and answers with what it then has.
      void moveWindow(request, response);
      return;
    case HAND_OFF_ROUTE:
      void takeRequest(request, response);
      return;
    default:
      response.writeHead(404).end();
  }
});

async function moveWindow(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  if (request.headers.authorization !== `Bearer ${handOffToken}`) {
    response.writeHead(401).end();
    return;
  }
  const { window } = session.bridge;
  const steps = {
    unmaximized: await window.unmaximize(),
    titled: await window.setTitle('Webstudio smoke test'),
    placed: await window.setBounds({ x: 120, y: 90, width: 1100, height: 700 }),
    bounds: await window.getBounds(),
    clipboard: await session.bridge.writeClipboardText('Webstudio ✓'),
    pasted: await session.bridge.readClipboardText(),
  };
  response.end(JSON.stringify(steps));
}

async function takeRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  if (request.headers.authorization !== `Bearer ${handOffToken}`) {
    response.writeHead(401).end();
    return;
  }
  response.writeProcessing();
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) {
    body += String(chunk);
  }
  const asked = parseLaunchRequest(body);
  // Written before the answer: the launcher ends as soon as it is answered, and whoever reads the log then must find it.
  report('asked', asked);
  response.writeHead(asked === undefined ? 400 : 204).end();
  await session.bridge.window.focus();
}

const stop = async (): Promise<void> => {
  report('stopping');
  server.close();
  await session.end();
  report('stopped');
  process.exit(0);
};
for (const name of ['SIGTERM', 'SIGINT'] as const) {
  process.once(name, () => void stop());
}

// "Restart to update": a new launch is started first, and waits for this server to end.
process.once('SIGUSR2', () => {
  session.restart();
  void stop();
});

if (process.env['STUB_SERVER_FAILS'] !== undefined) {
  console.error('the stub was told to fail');
  process.exit(3);
}
if (process.env['STUB_SERVER_HELPER'] !== undefined) {
  // What a real server leaves behind when it is killed: a development server, say.
  // `detached` is how the real server starts most of them: a group of its own, so one can be stopped with all it started.
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
    stdio: 'ignore',
    detached: process.env['STUB_SERVER_HELPER'] === 'detached',
  });
  report('helper', { pid: helper.pid });
}
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const port = typeof address === 'object' ? address?.port : undefined;
process.stdout.write(formatReadyLine({ url: `http://127.0.0.1:${String(port)}/?token=${oneTimeToken}`, handOffToken }));
const session = startShellSession({ input: process.stdin, onGone: () => void stop() });
session.bridge.onEvent((event) => report('event', event));
