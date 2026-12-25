// Files and web `Response`s onto a node:http response: what Electron's `net.fetch(file://…)` and `protocol.handle`
// did for the three custom schemes, for a server that answers plain HTTP.
//
// A file is streamed, never read whole: a video in a project's `public/` folder or a speech model is as large as it
// is (AGENTS.md rule 11). One `Range` is honoured, because a `<video>` seeks with it and Electron's file fetch did.
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

/** The types a browser must be told: scripts, styles and documents are refused or misread without one. The rest are downloads either way. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function contentTypeOf(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Ends `response` with a status and nothing else. */
export function sendStatus(response: ServerResponse, status: number, headers: Readonly<Record<string, string>> = {}): void {
  response.writeHead(status, { 'Content-Length': '0', ...headers }).end();
}

/**
 * Streams the file at `file` to `response`: 404 when it is not a file, 206 for the one range asked for, 416 for a
 * range outside it. `headers` are added to every answer.
 */
export async function sendFile(request: IncomingMessage, response: ServerResponse, file: string, headers: Readonly<Record<string, string>>): Promise<void> {
  let size: number;
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) {
      sendStatus(response, 404, headers);
      return;
    }
    size = stat.size;
  } catch {
    sendStatus(response, 404, headers);
    return;
  }
  const range = requestedRange(request.headers.range, size);
  if (range === 'unsatisfiable') {
    sendStatus(response, 416, { ...headers, 'Content-Range': `bytes */${String(size)}` });
    return;
  }
  const first = range?.first ?? 0;
  const last = range?.last ?? size - 1;
  const length = size === 0 ? 0 : last - first + 1;
  response.writeHead(range === undefined ? 200 : 206, {
    'Content-Type': contentTypeOf(file),
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    ...(range === undefined ? {} : { 'Content-Range': `bytes ${String(first)}-${String(last)}/${String(size)}` }),
    ...headers,
  });
  if (request.method === 'HEAD' || length === 0) {
    response.end();
    return;
  }
  try {
    await pipeline(fs.createReadStream(file, { start: first, end: last }), response);
  } catch {
    // The page went away mid-file, or the file did: the headers are sent, so the broken connection is the answer.
    response.destroy();
  }
}

interface ByteRange {
  readonly first: number;
  readonly last: number;
}

/** The one range a `Range` header asks for, clamped to the file; undefined for no header or one this does not read (the whole file answers it). */
function requestedRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | undefined {
  if (header === undefined) {
    return undefined;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return undefined;
  }
  const from = match[1] ?? '';
  const to = match[2] ?? '';
  if (from === '' && to === '') {
    return undefined;
  }
  if (from === '') {
    // `bytes=-500`: the last 500 bytes.
    const suffix = Number(to);
    return suffix === 0 || size === 0 ? 'unsatisfiable' : { first: Math.max(0, size - suffix), last: size - 1 };
  }
  const first = Number(from);
  if (!Number.isSafeInteger(first) || first >= size) {
    return 'unsatisfiable';
  }
  const last = to === '' ? size - 1 : Math.min(Number(to), size - 1);
  return last < first ? 'unsatisfiable' : { first, last };
}

/** Sends a web `Response` (what the scheme handlers answer with) as it is: status, headers, and the body as it streams. */
export async function sendWebResponse(response: ServerResponse, answer: Response, headers: Readonly<Record<string, string>> = {}): Promise<void> {
  const sent: Record<string, string> = {};
  answer.headers.forEach((value, name) => {
    sent[name] = value;
  });
  response.writeHead(answer.status, { ...sent, ...headers });
  const body = answer.body;
  if (body === null) {
    response.end();
    return;
  }
  const reader = body.getReader();
  try {
    // Ends with the body: each pass writes one chunk of it and waits for the page to take it.
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (!response.write(chunk.value)) {
        await new Promise<void>((resolve) => response.once('drain', resolve));
      }
    }
    response.end();
  } catch {
    response.destroy();
  }
}
