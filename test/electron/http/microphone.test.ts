// Goal: in the desktop shell on Linux dictation hears the microphone through the server: the samples the recorder
// writes reach the page in dictation's format, whole and in order; the recorder ends when the page stops listening; and
// no page but the shell's own is ever given them.
// Methodology: the route over a real HTTP server, with a stand-in recorder program first on the search path that
// writes known samples and then waits to be stopped. The page's reader is the real one, given the server's address by a
// stand-in `fetch`. No microphone is opened.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { recordMicrophone } from '#dist/electron/host/node/microphoneRecorder.js';
import { sendMicrophone } from '#dist/electron/http/microphoneRoute.js';
import type * as ServerMicrophoneModule from '../../../src/ipc/serverMicrophone.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const isModule = (value: unknown): value is typeof ServerMicrophoneModule => typeof value === 'object' && value !== null && 'openServerMicrophone' in value;
const loaded = loadRendererModule('src/ipc/serverMicrophone.ts');
assert.ok(isModule(loaded));
const { openServerMicrophone } = loaded;

const CHUNK = 1_600;
const CHUNKS = 3;

/** A `parecord` that writes a rising ramp, in uneven pieces, says when it was stopped, and never ends by itself. */
function recorderIn(root: string): { readonly environment: NodeJS.ProcessEnv; readonly stopped: string } {
  const programs = path.join(root, 'programs');
  const stopped = path.join(root, 'stopped');
  fs.mkdirSync(programs);
  const source = `#!${process.execPath}
const samples = Buffer.alloc(${String(CHUNK * CHUNKS * 2)});
for (let index = 0; index < ${String(CHUNK * CHUNKS)}; index += 1) samples.writeInt16LE(index * 4, index * 2);
process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(stopped)}, ''); process.exit(0); });
for (let at = 0; at < samples.length; at += 1001) process.stdout.write(samples.subarray(at, at + 1001));
setInterval(() => undefined, 1000);
`;
  fs.writeFileSync(path.join(programs, 'parecord'), source, { mode: 0o755 });
  return { environment: { ...process.env, PATH: programs }, stopped };
}

async function world(context: TestContext, client: 'tab' | 'shell', programs: 'recorder' | 'none') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-microphone-'));
  const { environment, stopped } = recorderIn(root);
  const searched = programs === 'recorder' ? environment : { ...environment, PATH: path.join(root, 'nothing') };
  const server = http.createServer((_request, response) => void sendMicrophone(response, { client, record: () => recordMicrophone(searched) }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const real = globalThis.fetch;
  Reflect.set(globalThis, 'fetch', (route: string, init: RequestInit) => real(`http://127.0.0.1:${String(address.port)}${route}`, init));
  context.onTestFinished(async () => {
    Reflect.set(globalThis, 'fetch', real);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { stopped };
}

test("the shell's page hears every sample, and the recorder ends when it stops listening", async (context) => {
  const { stopped } = await world(context, 'shell', 'recorder');
  const heard: { readonly samples: Float32Array; readonly rms: number }[] = [];
  const opened = await openServerMicrophone((samples, rms) => heard.push({ samples, rms }));
  assert.ok(opened.ok);
  await waitFor({ what: 'three chunks', read: () => heard.length, until: (count) => count === CHUNKS });
  const all = heard.flatMap(({ samples }) => [...samples]);
  assert.equal(all.length, CHUNK * CHUNKS);
  assert.ok(all.every((sample, index) => sample === (index * 4) / 32_768));
  assert.ok(heard.every(({ rms }, index) => rms > (heard[index - 1]?.rms ?? 0)));
  assert.ok(!fs.existsSync(stopped));
  opened.value();
  await waitFor({ what: 'the recorder is stopped', read: () => fs.existsSync(stopped), until: (there) => there });
});

test("a browser's tab is refused", async (context) => {
  await world(context, 'tab', 'recorder');
  const refused = await openServerMicrophone(() => assert.fail('a tab heard the microphone'));
  assert.deepEqual(refused, { ok: false, error: 'failed' });
});

test('a computer without a recorder says it has none', async (context) => {
  await world(context, 'shell', 'none');
  assert.deepEqual(await openServerMicrophone(() => assert.fail('nothing records')), { ok: false, error: 'unsupported' });
});
