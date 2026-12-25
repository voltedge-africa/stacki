// Goal: a page is told of a failed preview only at an address that is a preview of ours: the server's loopback, or
// the name the page itself was opened by, under the page's own scheme.
// Method: the parser itself, as the server runs it (no page) and as a page runs it (a `location` of its own).
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { parsePreviewFailure } from '#dist/shared/ipc/previewFailure.js';

function asPage<T>(href: string, work: () => T): T {
  const url = new URL(href);
  Object.defineProperty(globalThis, 'location', { value: { hostname: url.hostname, protocol: url.protocol }, configurable: true });
  try {
    return work();
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
  }
}

test('in the server a failed preview is at a loopback http address, and its hash is dropped', () => {
  assert.equal(parsePreviewFailure('http://127.0.0.1:4321/about/#avb-design'), 'http://127.0.0.1:4321/about/');
  assert.equal(parsePreviewFailure('http://localhost:4321/'), 'http://localhost:4321/');
  assert.throws(() => parsePreviewFailure('https://127.0.0.1:4321/'), /local HTTP/);
  assert.throws(() => parsePreviewFailure('http://workstation.example.ts.net:47611/'), /loopback host/);
  assert.throws(() => parsePreviewFailure('http://user:secret@127.0.0.1:4321/'), /credentials/);
});

test('a page opened by another name is told of a failure at that name, under its own scheme', () => {
  const page = 'https://workstation.example.ts.net:47610/';
  assert.equal(
    asPage(page, () => parsePreviewFailure('https://workstation.example.ts.net:47611/about/#avb-design')),
    'https://workstation.example.ts.net:47611/about/',
  );
  assert.equal(
    asPage(page, () => parsePreviewFailure('http://127.0.0.1:47611/')),
    'http://127.0.0.1:47611/',
    'loopback is still the server',
  );
  assert.throws(() => asPage(page, () => parsePreviewFailure('https://evil.example:47611/')), /local HTTP/);
  assert.throws(() => asPage(page, () => parsePreviewFailure('http://workstation.example.ts.net:47611/')), /loopback host/, 'not under another scheme');
  assert.throws(() => asPage(page, () => parsePreviewFailure('https://user:secret@workstation.example.ts.net:47611/')), /credentials/);
  // A page that is a file, or anything but http and https, vouches for no name.
  assert.throws(() => asPage('file:///index.html', () => parsePreviewFailure('https://workstation.example.ts.net:47611/')), /local HTTP/);
});
