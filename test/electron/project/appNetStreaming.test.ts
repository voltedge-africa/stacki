// Goal: `net.fetch` passes a body of any size, both ways, in chunks: far past 5 MiB arrives whole, a slow reader
// slows the sender, another app cannot read it, and no upload file is left.
// Method: the SDK as apps get it, run in a context whose parent is the real host functions, against a local server
// standing in for the declared host.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import { test, type TestContext } from 'vite-plus/test';
import { parseAppManifest } from '#dist/shared/properties/apps.js';
import { APP_NET_LIMITS, parseAppNetRequest, parseAppNetStreamOperation } from '#dist/shared/properties/appNet.js';
import { appSdkSource } from '#dist/shared/properties/appSdk.js';
import { toRecord } from '#dist/shared/core/record.js';
import { appNetFetch, createAppNetRate } from '#dist/electron/project/appNetFetch.js';
import { createAppNetStreams } from '#dist/electron/project/appNetStreams.js';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';

const BODY_BYTES = 12 * 1024 * 1024 + 7;

interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly encoding?: string;
}

interface Sdk {
  readonly net: {
    readonly fetch: (params: unknown) => Promise<Reply>;
    readonly stream: (params: unknown) => Promise<Reply>;
  };
}

const isSdk = (value: unknown): value is Sdk => typeof value === 'object' && value !== null && 'net' in value;
const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

async function editor(context: TestContext) {
  // /echo answers the digest of what it was sent; /large answers BODY_BYTES of text.
  const server = http.createServer((request, response) => {
    if (request.url === '/echo') {
      const hash = createHash('sha256');
      request.on('data', (chunk: Buffer) => hash.update(chunk));
      request.on('end', () => response.end(hash.digest('hex')));
      return;
    }
    response.end('y'.repeat(BODY_BYTES));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const uploads = longTemporaryFolder('webstudio-app-uploads-');
  const streams = createAppNetStreams(() => uploads);
  const manifest = parseAppManifest({
    manifestVersion: 1,
    id: 'files',
    name: 'Files',
    version: '1.0.0',
    entry: 'index.html',
    network: [{ host: 'files.example.test', purpose: 'Files' }],
  });
  const rate = createAppNetRate(() => 0);
  const chunkSizes: number[] = [];
  let heard: (event: unknown) => void = () => undefined;
  const parent = {
    postMessage: (message: { readonly id: number; readonly method: string; readonly params: unknown; readonly v: number }) => {
      // As it arrives in the editor: plain data of its own.
      const params: unknown = JSON.parse(JSON.stringify(message.params ?? {}));
      const run = async (): Promise<unknown> => {
        if (message.method === 'net.fetch') {
          return appNetFetch(manifest, parseAppNetRequest(params), rate, {
            fetch: (url, init) => fetch(url.replace('https://files.example.test', `http://127.0.0.1:${String(address.port)}`), init),
            now: () => 0,
            accessToken: async () => 'token',
            streams,
          });
        }
        if (message.method.startsWith('net.')) {
          const operation = parseAppNetStreamOperation({ ...toRecord(params), kind: message.method.slice(4) });
          const answer = await streams.run(manifest.id, operation);
          if (answer.kind === 'read') {
            chunkSizes.push(Buffer.from(answer.body, 'base64').length);
          }
          return answer;
        }
        return {};
      };
      void run().then(
        (value) => heard({ source: parent, data: { webstudio: 'host', v: message.v, id: message.id, ok: true, value } }),
        (error: unknown) => heard({ source: parent, data: { webstudio: 'host', v: message.v, id: message.id, ok: false, error: { message: String(error) } } }),
      );
    },
  };
  const window: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === 'message') {
        heard = listener;
      }
    },
  };
  runInNewContext(appSdkSource(), { window, console, btoa, atob, TextEncoder, TextDecoder, Blob, ReadableStream });
  const sdk = window['webstudio'];
  assert.ok(isSdk(sdk));
  return { net: sdk.net, chunkSizes, uploads, streams };
}

test('a request body far past 5 MiB is uploaded in chunks and arrives as it was', async (context) => {
  const { net, uploads } = await editor(context);
  const sent = new Uint8Array(BODY_BYTES).map((_byte, index) => index % 251);
  for (const body of [sent, new Blob([sent])]) {
    const reply = await net.fetch({ url: 'https://files.example.test/echo', method: 'POST', body });
    assert.equal(reply.body, digest(sent));
  }
  const text = 'é'.repeat(4 * 1024 * 1024);
  const reply = await net.fetch({ url: 'https://files.example.test/echo', method: 'PUT', body: text });
  assert.equal(reply.body, digest(text));
  assert.deepEqual(fs.readdirSync(uploads), [], `no upload is left in ${path.basename(uploads)}`);
});

test('a large answer arrives whole through net.fetch, and a chunk at a time through net.stream', async (context) => {
  const { net, chunkSizes } = await editor(context);
  const whole = await net.fetch({ url: 'https://files.example.test/large' });
  assert.equal(whole.encoding, 'utf8');
  assert.equal(digest(String(whole.body)), digest('y'.repeat(BODY_BYTES)));
  chunkSizes.length = 0;
  const reply = await net.stream({ url: 'https://files.example.test/large' });
  assert.ok(reply.body instanceof ReadableStream);
  const reader = reply.body.getReader();
  let bytes = 0;
  const first = await reader.read();
  assert.ok(ArrayBuffer.isView(first.value));
  bytes += first.value.byteLength;
  assert.equal(chunkSizes.length, 1, 'nothing is read ahead of the app');
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    assert.ok(ArrayBuffer.isView(part.value));
    bytes += part.value.byteLength;
  }
  assert.equal(bytes, BODY_BYTES);
  assert.ok(Math.max(...chunkSizes) <= APP_NET_LIMITS.chunkBytes);
});

test('another app cannot read or add to a body that is not its own', async (context) => {
  const { streams } = await editor(context);
  const made = await streams.run('files', { kind: 'upload', upload: undefined, chunk: 'aGk=' });
  assert.ok(made.kind === 'upload');
  await assert.rejects(streams.run('other', { kind: 'upload', upload: made.upload, chunk: 'aGk=' }), /not there/);
  await streams.run('files', { kind: 'cancel', stream: made.upload });
  await assert.rejects(streams.take('files', made.upload), /not there/);
});
