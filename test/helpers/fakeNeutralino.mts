// A stand-in for Neutralino's own server: the globals script that gives the access token once, and the WebSocket that
// carries native calls and events. It enforces the allow list of the real `desktop/neutralino.config.json`, so a call the
// real shell would refuse is refused here too.
//
// Suites run it inside themselves (`startFakeNeutralino`), or as a program in the place of the real one: then it reads its
// port from the bundle the launcher wrote, as the real one does, and SIGUSR2 is the person clicking the close button. As a
// program it writes each call it took as a line of the file `WEBSTUDIO_FAKE_SHELL_CALLS` names, for a suite whose server
// is not the stub and so does not log them itself.

import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CONFIG_FILE = fileURLToPath(new URL('../../desktop/neutralino.config.json', import.meta.url));

export interface NativeCall {
  readonly method: string;
  readonly data: unknown;
}

export interface FakeNeutralino {
  readonly port: number;
  readonly calls: readonly NativeCall[];
  readonly emit: (event: string, data?: unknown) => void;
  /** Breaks the socket, as the shell's process ending does. */
  readonly drop: () => void;
  readonly close: () => Promise<void>;
}

export interface FakeOptions {
  readonly port?: number;
  /** The `returnValue` of a call; a promise is a dialog that somebody has yet to answer. */
  readonly answer?: (call: NativeCall) => unknown;
  /** The error a call gets in place of an answer, as the released program gives for a method it does not have. */
  readonly refuse?: (call: NativeCall) => { readonly code: string; readonly message: string } | undefined;
  readonly onExit?: () => void;
}

function field(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
}

function allowedMethods(): readonly unknown[] {
  const list = field(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')), 'nativeAllowList');
  return Array.isArray(list) ? list : [];
}

export async function startFakeNeutralino(options: FakeOptions = {}): Promise<FakeNeutralino> {
  const token = `${randomBytes(8).toString('hex')}.${randomBytes(8).toString('hex')}`;
  const allowed = allowedMethods();
  const calls: NativeCall[] = [];
  const sockets = new Set<Duplex>();
  let given = false;

  const server = http.createServer((request, response) => {
    if (request.url !== '/__neutralino_globals.js') {
      response.writeHead(404).end();
      return;
    }
    response.end(`var NL_OS='Linux';var NL_TOKEN='${given ? '' : token}';`);
    given = true;
  });
  server.on('upgrade', (request, socket) => {
    const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams;
    if (query.get('extensionId') !== 'webstudioServer' || query.get('connectToken') !== token.split('.')[1]) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const accept = createHash('sha1')
      .update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    receiveTexts(socket, (text) => void answer(socket, text));
    // The real window appears and gets the focus.
    emit('windowFocus');
  });

  const answer = async (socket: Duplex, text: string): Promise<void> => {
    const message: unknown = JSON.parse(text);
    const call: NativeCall = { method: String(field(message, 'method')), data: field(message, 'data') };
    const reply = (data: unknown): boolean => socket.write(textFrame(JSON.stringify({ id: field(message, 'id'), method: call.method, data })));
    if (field(message, 'accessToken') !== token) {
      reply({ error: { code: 'NE_RT_INVTOKN', message: 'Invalid or expired token' } });
    } else if (!allowed.includes(call.method)) {
      reply({ error: { code: 'NE_RT_NATPRME', message: `Missing permission to execute the native method: ${call.method}` } });
    } else {
      calls.push(call);
      if (call.method === 'app.exit') {
        options.onExit?.();
        socket.end();
        return;
      }
      const error = options.refuse?.(call);
      reply(error === undefined ? { success: true, returnValue: await options.answer?.(call) } : { error });
    }
  };

  const emit = (event: string, data: unknown = undefined): void => {
    for (const socket of sockets) {
      socket.write(textFrame(JSON.stringify({ event, data })));
    }
  };
  const drop = (): void => {
    for (const socket of sockets) {
      socket.destroy();
    }
  };

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : 0,
    calls,
    emit,
    drop,
    close: () => {
      drop();
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  const long = payload.length > 125;
  const header = Buffer.alloc(long ? 4 : 2);
  header[0] = 0x81;
  header[1] = long ? 126 : payload.length;
  if (long) {
    header.writeUInt16BE(payload.length, 2);
  }
  return Buffer.concat([header, payload]);
}

/** Reads the client's masked text frames; the bridge sends nothing near the 64 KB where a third length form begins. */
function receiveTexts(socket: Duplex, onText: (text: string) => void): void {
  let unread = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    unread = Buffer.concat([unread, chunk]);
    while (unread.length >= 6) {
      const short = (unread[1] ?? 0) & 0x7f;
      const start = short === 126 ? 4 : 2;
      const size = short === 126 ? unread.readUInt16BE(2) : short;
      if (unread.length < start + 4 + size) {
        return;
      }
      const mask = unread.subarray(start, start + 4);
      const payload = unread.subarray(start + 4, start + 4 + size).map((byte, index) => byte ^ (mask[index % 4] ?? 0));
      const kind = (unread[0] ?? 0) & 0x0f;
      unread = unread.subarray(start + 4 + size);
      if (kind === 1) {
        onText(Buffer.from(payload).toString('utf8'));
      } else if (kind === 8) {
        socket.end();
      }
    }
  });
}

/** One file of a bundle, found the way Neutralino finds it (its `resources.cpp`). */
export function readBundled(bundle: Buffer, name: string): Buffer {
  const headerBytes = bundle.readUInt32LE(4) - 8;
  const entry = field(field(JSON.parse(bundle.toString('utf8', 16, 16 + headerBytes)), 'files'), name);
  const start = headerBytes + 16 + Number(field(entry, 'offset'));
  return bundle.subarray(start, start + Number(field(entry, 'size')));
}

const BOUNDS = { x: 40, y: 50, width: 1200, height: 800 };

function windowAnswer(call: NativeCall): unknown {
  switch (call.method) {
    case 'window.getSize':
      return { width: BOUNDS.width, height: BOUNDS.height };
    case 'window.getPosition':
      return { x: BOUNDS.x, y: BOUNDS.y };
    case 'window.isMaximized':
    case 'window.isFullScreen':
      return false;
    default:
      return undefined;
  }
}

async function runAsProgram(): Promise<void> {
  const folder = process.argv.find((entry) => entry.startsWith('--path='))?.slice('--path='.length);
  const config: unknown = JSON.parse(readBundled(fs.readFileSync(path.join(String(folder), 'resources.neu')), 'neutralino.config.json').toString('utf8'));
  const callsFile = process.env['WEBSTUDIO_FAKE_SHELL_CALLS'];
  const answer = (call: NativeCall): unknown => {
    if (callsFile !== undefined) {
      fs.appendFileSync(callsFile, `${call.method}\n`);
    }
    return windowAnswer(call);
  };
  const fake = await startFakeNeutralino({ port: Number(field(config, 'port')), answer, onExit: () => process.exit(0) });
  process.on('SIGUSR2', () => fake.emit('windowClose'));
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '.')).href || process.env['WEBSTUDIO_FAKE_SHELL'] === 'run') {
  await runAsProgram();
}
