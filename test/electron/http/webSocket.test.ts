// Goal: the server's own WebSocket end speaks the protocol a browser speaks: the handshake, whole messages in both
// directions at any size, fragments joined, pings answered, the closing handshake, and a client that breaks the
// protocol closed rather than believed.
// Method: a real node:http server with the module from the build on its `upgrade`. Node's own WebSocket client is
// the browser for whole messages; a raw socket writes the frames no well-behaved client sends (fragments, pings, an
// unmasked frame). Nothing waits on a clock: every step awaits the event it is about.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { test, type TestContext } from 'vite-plus/test';
import { acceptWebSocket, isWebSocketUpgrade, type WebSocketConnection } from '#dist/electron/http/webSocket.js';

interface Echo {
  readonly port: number;
  /** Resolves when the server's end has closed. */
  readonly closed: Promise<void>;
}

/** A server that sends every message back as it came. */
async function echoServer(context: TestContext): Promise<Echo> {
  const server = http.createServer();
  let reportClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    reportClosed = resolve;
  });
  // An upgraded socket is no longer the HTTP server's to close, and the server does not stop while one is open.
  const sockets = new Set<Duplex>();
  server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    assert.equal(isWebSocketUpgrade(request), true);
    sockets.add(socket);
    const connection: WebSocketConnection = acceptWebSocket(request, socket, head);
    connection.listen({ onMessage: (data) => connection.send(data), onClose: reportClosed });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return { port: address.port, closed };
}

async function openClient(port: number): Promise<WebSocket> {
  const client = new WebSocket(`ws://127.0.0.1:${String(port)}/socket`);
  client.binaryType = 'arraybuffer';
  await new Promise<void>((resolve, reject) => {
    client.addEventListener('open', () => resolve());
    client.addEventListener('error', () => reject(new Error('the client could not connect')));
  });
  return client;
}

function nextMessage(client: WebSocket): Promise<unknown> {
  return new Promise((resolve) => {
    client.addEventListener('message', (event: MessageEvent<unknown>) => resolve(event.data), { once: true });
  });
}

test('text and bytes come back as they were sent, at the sizes a frame length changes form', async (context) => {
  const { port } = await echoServer(context);
  const client = await openClient(port);
  // 125 and 126 bytes, 65535 and 65536: the three ways a frame writes its length.
  for (const length of [0, 1, 125, 126, 65_535, 65_536, 300_000]) {
    const text = 'é'.repeat(Math.floor(length / 2)) + 'x'.repeat(length % 2);
    const answered = nextMessage(client);
    client.send(text);
    assert.equal(await answered, text, `text of ${String(length)} bytes`);
    const bytes = randomBytes(length);
    const echoed = nextMessage(client);
    client.send(bytes);
    const back = await echoed;
    assert.ok(back instanceof ArrayBuffer);
    assert.ok(Buffer.from(back).equals(bytes), `bytes of ${String(length)}`);
  }
  client.close();
});

test('no size limit: 48 MiB of bytes cross in one message, each way', async (context) => {
  const { port } = await echoServer(context);
  const client = await openClient(port);
  const bytes = randomBytes(48 * 1024 * 1024);
  const echoed = nextMessage(client);
  client.send(bytes);
  const back = await echoed;
  assert.ok(back instanceof ArrayBuffer);
  assert.equal(back.byteLength, bytes.length);
  assert.equal(createHash('sha256').update(Buffer.from(back)).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
  client.close();
});

test('closing from the client ends the connection on the server', async (context) => {
  const { port, closed } = await echoServer(context);
  const client = await openClient(port);
  const ended = new Promise<number>((resolve) => client.addEventListener('close', (event) => resolve(event.code)));
  client.close(1000);
  assert.equal(await ended, 1000);
  await closed;
});

// ---------------------------------------------------------------------------
// Frames written by hand
// ---------------------------------------------------------------------------

/** One client frame: masked, as every client frame is, unless `masked` says otherwise. */
function frame(opcode: number, payload: Buffer, shape: { readonly final: boolean; readonly masked: boolean }): Buffer {
  assert.ok(payload.length <= 125, 'a hand-written frame is short');
  const header = Buffer.from([(shape.final ? 0x80 : 0) | opcode, (shape.masked ? 0x80 : 0) | payload.length]);
  if (!shape.masked) {
    return Buffer.concat([header, payload]);
  }
  const key = randomBytes(4);
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) {
    body.writeUInt8(body.readUInt8(index) ^ key.readUInt8(index % 4), index);
  }
  return Buffer.concat([header, key, body]);
}

interface RawClient {
  readonly socket: net.Socket;
  /** Waits until at least `count` bytes of frames have arrived after the handshake, and takes them. */
  readonly take: (count: number) => Promise<Buffer>;
}

async function rawClient(port: number, context: TestContext): Promise<RawClient> {
  const socket = net.connect(port, '127.0.0.1');
  context.onTestFinished(() => {
    socket.destroy();
  });
  let received: Buffer = Buffer.alloc(0);
  let wake: () => void = () => undefined;
  socket.on('data', (chunk: Buffer) => {
    received = Buffer.concat([received, chunk]);
    wake();
  });
  socket.on('close', () => wake());
  const arrived = (): Promise<void> =>
    new Promise((resolve) => {
      wake = resolve;
    });
  await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
  const key = randomBytes(16).toString('base64');
  socket.write(
    `GET /socket HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  // Each pass waits for more bytes; the server's answer or the socket's end is the bound.
  for (let end = received.indexOf('\r\n\r\n'); end < 0; end = received.indexOf('\r\n\r\n')) {
    assert.equal(socket.destroyed, false, 'the handshake was not answered');
    await arrived();
  }
  const end = received.indexOf('\r\n\r\n');
  const answer = received.subarray(0, end).toString('latin1');
  assert.match(answer, /^HTTP\/1\.1 101 /);
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  assert.ok(answer.includes(`Sec-WebSocket-Accept: ${accept}`), 'the accept key answers this handshake');
  received = received.subarray(end + 4);
  return {
    socket,
    take: async (count) => {
      for (let have = received.length; have < count; have = received.length) {
        assert.equal(socket.destroyed, false, `the server closed with ${String(have)} of ${String(count)} bytes sent`);
        await arrived();
      }
      const taken = received.subarray(0, count);
      received = received.subarray(count);
      return taken;
    },
  };
}

const whole = { final: true, masked: true } as const;

test('fragments are joined into one message, with a ping answered in between', async (context) => {
  const { port } = await echoServer(context);
  const client = await rawClient(port, context);
  client.socket.write(frame(0x1, Buffer.from('Hel'), { final: false, masked: true }));
  client.socket.write(frame(0x9, Buffer.from('ping!'), whole));
  // The pong carries the ping's payload, and comes before the message is whole.
  assert.deepEqual([...(await client.take(7))], [0x8a, 5, ...Buffer.from('ping!')]);
  client.socket.write(frame(0x0, Buffer.from('lo, '), { final: false, masked: true }));
  client.socket.write(frame(0x0, Buffer.from('page'), whole));
  const text = 'Hello, page';
  assert.deepEqual([...(await client.take(2 + text.length))], [0x81, text.length, ...Buffer.from(text)]);
});

test('frames that arrive a byte at a time are still read', async (context) => {
  const { port } = await echoServer(context);
  const client = await rawClient(port, context);
  for (const byte of frame(0x2, Buffer.from([1, 2, 3, 4, 5]), whole)) {
    client.socket.write(Buffer.from([byte]));
  }
  assert.deepEqual([...(await client.take(7))], [0x82, 5, 1, 2, 3, 4, 5]);
});

test('a client that breaks the protocol is closed with the code that says so', async (context) => {
  const cases: readonly (readonly [string, Buffer, number])[] = [
    ['an unmasked frame', frame(0x1, Buffer.from('plain'), { final: true, masked: false }), 1002],
    ['a continuation of nothing', frame(0x0, Buffer.from('lost'), whole), 1002],
    ['an opcode nobody defined', frame(0x3, Buffer.alloc(0), whole), 1002],
    ['a fragmented ping', frame(0x9, Buffer.alloc(0), { final: false, masked: true }), 1002],
    ['text that is not UTF-8', frame(0x1, Buffer.from([0xff, 0xfe]), whole), 1007],
  ];
  for (const [what, bytes, code] of cases) {
    const { port, closed } = await echoServer(context);
    const client = await rawClient(port, context);
    client.socket.write(bytes);
    assert.deepEqual([...(await client.take(4))], [0x88, 2, code >> 8, code & 0xff], what);
    await closed;
  }
});

test('only a version 13 request with a key is a WebSocket this end speaks', async (context) => {
  const server = http.createServer();
  const seen: boolean[] = [];
  server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => {
    seen.push(isWebSocketUpgrade(request));
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const ask = (headers: string): Promise<void> =>
    new Promise((resolve) => {
      const socket = net.connect(address.port, '127.0.0.1', () => socket.write(`GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\n${headers}\r\n`));
      socket.on('close', () => resolve());
      socket.resume();
    });
  await ask('Upgrade: websocket\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n');
  await ask('Upgrade: websocket\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 8\r\n');
  await ask('Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n');
  await ask('Upgrade: h2c\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n');
  assert.deepEqual(seen, [true, false, false, false]);
});
