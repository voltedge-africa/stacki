// A page's end of the server's socket, for suites: the WebSocket handshake with the headers a signed-in page
// sends (Node's own client cannot set Cookie or Origin), then calls and events through the real codec and parsers.
//
// It reads only what the server's end writes (electron/http/webSocket.ts): whole, unmasked frames. That is enough
// here because the server's own suite (test/electron/http/webSocket.test.ts) is where the protocol is proven.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { decodeWire, encodeWire } from '#dist/shared/ipc/wireCodec.js';
import { parseServerMessage, type ClientMessage, type ServerMessage } from '#dist/shared/ipc/wireProtocol.js';

export interface WirePage {
  /** Makes a call and resolves with its result message. */
  readonly invoke: (channel: string, payload?: unknown) => Promise<Extract<ServerMessage, { readonly kind: 'result' }>>;
  readonly send: (message: ClientMessage) => void;
  /** Resolves with the first message, already received or still to come, that `wanted` accepts. */
  readonly waitFor: (wanted: (message: ServerMessage) => boolean) => Promise<ServerMessage>;
  /** Resolves once the server has closed the connection. */
  readonly closed: Promise<void>;
  readonly close: () => void;
}

export interface WirePageAddress {
  readonly port: number;
  readonly path: string;
  /** The session cookie, `name=value`. */
  readonly cookie: string;
}

export async function openWirePage(address: WirePageAddress): Promise<WirePage> {
  const origin = `http://127.0.0.1:${String(address.port)}`;
  const socket = net.connect(address.port, '127.0.0.1');
  let buffered: Buffer = Buffer.alloc(0);
  let upgraded = false;
  const messages: ServerMessage[] = [];
  let watchers: (() => void)[] = [];
  const notify = (): void => {
    const waiting = watchers;
    watchers = [];
    for (const watcher of waiting) {
      watcher();
    }
  };
  let reportClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    reportClosed = resolve;
  });
  socket.on('close', () => {
    reportClosed();
    notify();
  });
  socket.on('error', () => undefined);
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (!upgraded) {
      const end = buffered.indexOf('\r\n\r\n');
      if (end < 0) {
        return;
      }
      assert.match(buffered.subarray(0, end).toString('latin1'), /^HTTP\/1\.1 101 /, 'the server accepted the socket');
      buffered = buffered.subarray(end + 4);
      upgraded = true;
    }
    // Each pass takes one whole frame or stops for more bytes.
    for (let frame = takeFrame(buffered); frame !== undefined; frame = takeFrame(buffered)) {
      buffered = frame.rest;
      if (frame.opcode === 0x1 || frame.opcode === 0x2) {
        messages.push(parseServerMessage(decodeWire(frame.opcode === 0x1 ? frame.payload.toString('utf8') : frame.payload)));
      }
    }
    notify();
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('error', reject);
  });
  socket.write(
    `GET ${address.path} HTTP/1.1\r\nHost: 127.0.0.1:${String(address.port)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: ${origin}\r\n` +
      `Cookie: ${address.cookie}\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  const waitFor: WirePage['waitFor'] = async (wanted) => {
    let from = 0;
    // One pass per batch the server sends; the connection's end is the bound.
    for (let open = true; open; open = !socket.destroyed) {
      const found = messages.find((message, index) => index >= from && wanted(message));
      if (found !== undefined) {
        return found;
      }
      from = messages.length;
      await new Promise<void>((resolve) => watchers.push(resolve));
    }
    const last = messages.find((message, index) => index >= from && wanted(message));
    assert.ok(last !== undefined, 'the connection closed before the awaited message came');
    return last;
  };
  let nextId = 1;
  const send: WirePage['send'] = (message) => {
    socket.write(clientFrame(encodeWire(message)));
  };
  return {
    invoke: async (channel, payload) => {
      const id = nextId;
      nextId += 1;
      send({ kind: 'invoke', id, channel, payload });
      const result = await waitFor((message) => message.kind === 'result' && message.id === id);
      assert.ok(result.kind === 'result');
      return result;
    },
    send,
    waitFor,
    closed,
    close: () => socket.destroy(),
  };
}

/** One masked client frame holding `data`, at any length. */
function clientFrame(data: string | Uint8Array): Buffer {
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  const first = 0x80 | (typeof data === 'string' ? 0x1 : 0x2);
  let header: Buffer;
  if (payload.length <= 125) {
    header = Buffer.from([first, 0x80 | payload.length]);
  } else if (payload.length <= 0xffff) {
    header = Buffer.alloc(4);
    header.writeUInt8(first, 0);
    header.writeUInt8(0x80 | 126, 1);
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header.writeUInt8(first, 0);
    header.writeUInt8(0x80 | 127, 1);
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const key = randomBytes(4);
  for (let index = 0; index < payload.length; index += 1) {
    payload.writeUInt8(payload.readUInt8(index) ^ key.readUInt8(index % 4), index);
  }
  return Buffer.concat([header, key, payload]);
}

/** The first whole server frame in `bytes` and what follows it, or undefined when it has not all arrived. */
function takeFrame(bytes: Buffer): { readonly opcode: number; readonly payload: Buffer; readonly rest: Buffer } | undefined {
  if (bytes.length < 2) {
    return undefined;
  }
  const short = bytes.readUInt8(1) & 0x7f;
  const extended = short === 126 ? 2 : short === 127 ? 8 : 0;
  if (bytes.length < 2 + extended) {
    return undefined;
  }
  const length = extended === 0 ? short : extended === 2 ? bytes.readUInt16BE(2) : Number(bytes.readBigUInt64BE(2));
  const start = 2 + extended;
  if (bytes.length < start + length) {
    return undefined;
  }
  return { opcode: bytes.readUInt8(0) & 0x0f, payload: bytes.subarray(start, start + length), rest: bytes.subarray(start + length) };
}
