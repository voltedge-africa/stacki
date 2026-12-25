// The server's end of a WebSocket (RFC 6455), over the socket node:http hands to an `upgrade` listener.
//
// Why our own: the server has one kind of client, the editor's page, and needs four things of the protocol: the
// opening handshake, whole messages in (text or bytes, fragmented or not), whole messages out, and the closing
// handshake. That is small enough to hold here, and it keeps the server free of a dependency whose native parts
// would have to be built for every platform the app ships on (docs/dependencies.md asks for a reason per package).
// Extensions (compression) are not offered: both ends are on one computer, where bytes are cheaper than a codec.
//
// Nothing here bounds a message's size: a message is the person's own content (a page, a pasted image), so it is as
// long as it is (AGENTS.md rule 11). The length a frame may claim is bounded only by what a number can hold.
//
// Plain callbacks, not Effect: this is the edge where node:http's own events arrive, and a connection's whole state
// is the three fields of `Inbound` below.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/** The GUID every WebSocket handshake hashes the client's key with (RFC 6455 §1.3). */
const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** Close codes this end sends (RFC 6455 §7.4.1). */
export const CLOSE_CODES = { normal: 1000, goingAway: 1001, protocolError: 1002, invalidData: 1007 } as const;

/** A control frame's payload is at most this long (RFC 6455 §5.5): the protocol's own limit, not ours. */
const CONTROL_PAYLOAD_BYTES_MAX = 125;

export interface WebSocketListeners {
  /** A whole message: text as a string, bytes as they came. */
  readonly onMessage: (data: string | Uint8Array) => void;
  /** The connection is over, however it ended. Called once. */
  readonly onClose: () => void;
}

export interface WebSocketConnection {
  /** Sends one whole message. Nothing is sent once the connection has closed. */
  readonly send: (data: string | Uint8Array) => void;
  /** Starts the closing handshake with `code` and ends the socket. */
  readonly close: (code: number) => void;
  /** Starts delivering what the client sends. Called once, by whoever holds the connection. */
  readonly listen: (listeners: WebSocketListeners) => void;
}

/** Whether `request` asks for a WebSocket this end can speak: version 13 with a key. */
export function isWebSocketUpgrade(request: IncomingMessage): boolean {
  const upgrade = request.headers.upgrade;
  const key = request.headers['sec-websocket-key'];
  return (
    request.method === 'GET' &&
    typeof upgrade === 'string' &&
    upgrade.toLowerCase() === 'websocket' &&
    typeof key === 'string' &&
    key.length > 0 &&
    request.headers['sec-websocket-version'] === '13'
  );
}

/**
 * Answers the opening handshake on `socket` and returns the connection. The caller has already decided that this
 * client may connect (its Host, its Origin, its session) and that `isWebSocketUpgrade` holds. Nothing is read
 * from the client until `listen` is called.
 */
export function acceptWebSocket(request: IncomingMessage, socket: Duplex, head: Buffer): WebSocketConnection {
  const key = String(request.headers['sec-websocket-key']);
  const accept = createHash('sha1')
    .update(key + HANDSHAKE_GUID)
    .digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  let open = true;
  let listeners: WebSocketListeners | undefined = undefined;
  const inbound = new Inbound();
  const finish = (): void => {
    if (!open) {
      return;
    }
    open = false;
    listeners?.onClose();
  };
  const close = (code: number): void => {
    if (!open) {
      return;
    }
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    socket.write(frameHeader(OPCODE.close, payload.length));
    // Ended, not destroyed: the close frame is still on its way out.
    socket.end(payload);
    finish();
  };
  const receive = (chunk: Buffer): void => {
    inbound.add(chunk);
    // Each pass takes one whole frame or stops for more bytes, so the loop ends with the bytes that have arrived.
    for (let frame = inbound.takeFrame(); frame !== undefined && open; frame = inbound.takeFrame()) {
      if (frame.kind === 'refused') {
        close(frame.code);
        return;
      }
      if (frame.kind === 'ping') {
        socket.write(frameHeader(OPCODE.pong, frame.payload.length));
        socket.write(frame.payload);
      } else if (frame.kind === 'close') {
        close(CLOSE_CODES.normal);
        return;
      } else if (frame.kind === 'message') {
        listeners?.onMessage(frame.data);
      }
    }
  };
  socket.on('close', finish);
  // A reset connection is a closed one; the reason is the client's and there is nobody to tell.
  socket.on('error', () => {
    socket.destroy();
    finish();
  });
  return {
    listen: (given) => {
      listeners = given;
      if (!open) {
        given.onClose();
        return;
      }
      socket.on('data', receive);
      if (head.length > 0) {
        receive(head);
      }
    },
    send: (data) => {
      if (!open) {
        return;
      }
      const text = typeof data === 'string';
      const payload = text ? Buffer.from(data, 'utf8') : data;
      // Header and payload in two writes: joining them would copy a message that may be tens of megabytes.
      socket.write(frameHeader(text ? OPCODE.text : OPCODE.binary, payload.length));
      socket.write(payload);
    },
    close,
  };
}

/** A server frame's header: final, unmasked, with the length in the shortest form that holds it. */
function frameHeader(opcode: number, length: number): Buffer {
  const first = 0x80 | opcode;
  if (length <= CONTROL_PAYLOAD_BYTES_MAX) {
    return Buffer.from([first, length]);
  }
  if (length <= 0xffff) {
    const header = Buffer.alloc(4);
    header[0] = first;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
    return header;
  }
  const header = Buffer.alloc(10);
  header[0] = first;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return header;
}

type InboundFrame =
  | { readonly kind: 'message'; readonly data: string | Uint8Array }
  | { readonly kind: 'ping'; readonly payload: Buffer }
  | { readonly kind: 'close' }
  /** A frame that was taken and asks nothing of the caller: a pong, or a fragment of a message not yet whole. */
  | { readonly kind: 'none' }
  | { readonly kind: 'refused'; readonly code: number };

/** The bytes that have arrived and the message being put together from its fragments. */
class Inbound {
  private chunks: Buffer[] = [];
  private buffered = 0;
  /** The fragments of the message under way, and whether it is text; undefined between messages. */
  private message: { readonly text: boolean; readonly parts: Buffer[] } | undefined = undefined;

  add(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
  }

  /** The next whole frame, or undefined when more bytes are needed. */
  takeFrame(): InboundFrame | undefined {
    const header = this.peek(2);
    if (header === undefined) {
      return undefined;
    }
    const first = header.readUInt8(0);
    const second = header.readUInt8(1);
    const final = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    const shortLength = second & 0x7f;
    // A client's frames are always masked (RFC 6455 §5.1), and no extension was agreed, so the reserved bits are zero.
    if (!masked || (first & 0x70) !== 0) {
      return { kind: 'refused', code: CLOSE_CODES.protocolError };
    }
    const extendedBytes = shortLength === 126 ? 2 : shortLength === 127 ? 8 : 0;
    const prefix = this.peek(2 + extendedBytes + 4);
    if (prefix === undefined) {
      return undefined;
    }
    const length = extendedBytes === 0 ? shortLength : extendedBytes === 2 ? prefix.readUInt16BE(2) : safeLength(prefix.readBigUInt64BE(2));
    if (length === undefined) {
      return { kind: 'refused', code: CLOSE_CODES.protocolError };
    }
    const headerBytes = 2 + extendedBytes + 4;
    if (this.buffered < headerBytes + length) {
      return undefined;
    }
    const frame = this.take(headerBytes + length);
    const payload = frame.subarray(headerBytes);
    unmask(payload, frame.subarray(headerBytes - 4, headerBytes));
    return this.accept({ opcode, payload, final });
  }

  private accept({ opcode, payload, final }: { readonly opcode: number; readonly payload: Buffer; readonly final: boolean }): InboundFrame {
    if (opcode >= OPCODE.close) {
      // A control frame is whole and short (RFC 6455 §5.5); one that is neither is not from a browser.
      if (!final || payload.length > CONTROL_PAYLOAD_BYTES_MAX) {
        return { kind: 'refused', code: CLOSE_CODES.protocolError };
      }
      if (opcode === OPCODE.close) {
        return { kind: 'close' };
      }
      if (opcode === OPCODE.ping) {
        return { kind: 'ping', payload };
      }
      return opcode === OPCODE.pong ? { kind: 'none' } : { kind: 'refused', code: CLOSE_CODES.protocolError };
    }
    if (opcode === OPCODE.continuation) {
      if (this.message === undefined) {
        return { kind: 'refused', code: CLOSE_CODES.protocolError };
      }
      this.message.parts.push(payload);
    } else if (opcode === OPCODE.text || opcode === OPCODE.binary) {
      if (this.message !== undefined) {
        return { kind: 'refused', code: CLOSE_CODES.protocolError };
      }
      this.message = { text: opcode === OPCODE.text, parts: [payload] };
    } else {
      return { kind: 'refused', code: CLOSE_CODES.protocolError };
    }
    if (!final) {
      return { kind: 'none' };
    }
    const whole = this.message;
    this.message = undefined;
    const bytes = whole.parts.length === 1 ? (whole.parts[0] ?? Buffer.alloc(0)) : Buffer.concat(whole.parts);
    if (!whole.text) {
      return { kind: 'message', data: bytes };
    }
    try {
      return { kind: 'message', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      return { kind: 'refused', code: CLOSE_CODES.invalidData };
    }
  }

  /** The first `count` bytes without taking them, or undefined when fewer have arrived. Only headers are peeked, so the copy is small. */
  private peek(count: number): Buffer | undefined {
    if (this.buffered < count) {
      return undefined;
    }
    const first = this.chunks[0];
    if (first !== undefined && first.length >= count) {
      return first;
    }
    this.chunks = [Buffer.concat(this.chunks)];
    return this.chunks[0];
  }

  /** Takes the first `count` bytes, joined once however many chunks they arrived in. */
  private take(count: number): Buffer {
    const joined = this.chunks.length === 1 ? (this.chunks[0] ?? Buffer.alloc(0)) : Buffer.concat(this.chunks);
    const rest = joined.subarray(count);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return joined.subarray(0, count);
  }
}

/** A 64-bit frame length as a number, or undefined when no number holds it exactly. */
function safeLength(length: bigint): number | undefined {
  return length <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(length) : undefined;
}

/**
 * Undoes the client's masking in place: each byte with the key's byte at its place modulo four. Four bytes at a
 * time while four are left, since a pasted image is tens of millions of bytes and this is the only pass over them.
 */
function unmask(payload: Buffer, key: Buffer): void {
  const mask = key.readUInt32LE(0);
  const wholeWords = payload.length - (payload.length % 4);
  for (let offset = 0; offset < wholeWords; offset += 4) {
    payload.writeUInt32LE((payload.readUInt32LE(offset) ^ mask) >>> 0, offset);
  }
  for (let offset = wholeWords; offset < payload.length; offset += 1) {
    payload.writeUInt8(payload.readUInt8(offset) ^ key.readUInt8(offset % 4), offset);
  }
}
