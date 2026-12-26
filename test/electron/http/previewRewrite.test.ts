// Goal: the three rewrites the preview proxy makes are exact: an address is swapped only when it is an address under
// a known origin, the frame script lands after the doctype and before everything else, and a site's policy is
// changed no more than the canvas needs.
// Method: the pure functions from the build, on the shapes a real site sends and on the ones that would go wrong.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vite-plus/test';
import {
  framablePolicy,
  injectionOffset,
  isComponentPreview,
  policyNonce,
  servedScript,
  swapOrigin,
  withoutStyleModules,
} from '#dist/electron/http/previewRewrite.js';

const SITE = 'http://127.0.0.1:4321';
const PROXY = 'http://127.0.0.1:47611';
const routes = new Map([[SITE, PROXY]]);

test('an address under a known origin has its origin swapped and the rest kept', () => {
  assert.equal(swapOrigin(SITE, routes), PROXY);
  assert.equal(swapOrigin(`${SITE}/`, routes), `${PROXY}/`);
  assert.equal(swapOrigin(`${SITE}/about/?draft=1#top`, routes), `${PROXY}/about/?draft=1#top`);
  assert.equal(swapOrigin(`${SITE}?x`, routes), `${PROXY}?x`);
  assert.equal(swapOrigin(`${SITE}#avb-design`, routes), `${PROXY}#avb-design`);
});

test('what is not such an address is left alone', () => {
  // Another port that only starts the same way, another host, another scheme, and text that mentions the address.
  for (const text of [
    'http://127.0.0.1:43210',
    'http://127.0.0.1:432',
    'http://localhost:4321',
    'https://127.0.0.1:4321',
    `See ${SITE} for the preview`,
    ` ${SITE}`,
    '',
    'http://',
  ]) {
    assert.equal(swapOrigin(text, routes), text, text);
  }
  assert.equal(swapOrigin(SITE, new Map()), SITE);
});

test('a text of any length is searched only at its head', () => {
  const page = `${SITE}/${'x'.repeat(5_000_000)}`;
  const swapped = swapOrigin(page, routes);
  assert.equal(swapped.length, page.length + PROXY.length - SITE.length);
  assert.ok(swapped.startsWith(`${PROXY}/xxx`));
  // No origin ends within a host's length: not an address, however it starts.
  const noEnd = `http://${'a'.repeat(1000)}`;
  assert.equal(swapOrigin(noEnd, routes), noEnd);
});

test('the script goes after the doctype, past comments and space before it', () => {
  assert.equal(injectionOffset('<!DOCTYPE html><html>', 'more-to-come'), '<!DOCTYPE html>'.length);
  assert.equal(injectionOffset('<!doctype html>\n<html>', 'complete'), '<!doctype html>'.length);
  assert.equal(injectionOffset('\n  <!-- built -->\n<!DOCTYPE html><p>', 'more-to-come'), '\n  <!-- built -->\n<!DOCTYPE html>'.length);
  const legacy = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">';
  assert.equal(injectionOffset(`${legacy}<html>`, 'more-to-come'), legacy.length);
  // A byte order mark, read one character per byte, is passed over.
  assert.equal(injectionOffset('\u00ef\u00bb\u00bf<!doctype html><p>', 'complete'), 3 + '<!doctype html>'.length);
});

test('a document with no doctype gets the script at its start', () => {
  assert.equal(injectionOffset('<html><head>', 'more-to-come'), 0);
  assert.equal(injectionOffset('  <p>text', 'more-to-come'), 2);
  assert.equal(injectionOffset('plain text', 'complete'), 0);
  assert.equal(injectionOffset('', 'complete'), 0);
});

test('while the opening could still be a doctype or a comment, more of the document is waited for', () => {
  for (const head of ['', '  ', '<', '<!', '<!doc', '<!DOCTYPE html', '<!-', '<!-- not closed', '<!-- a --> ']) {
    assert.equal(injectionOffset(head, 'more-to-come'), undefined, JSON.stringify(head));
    assert.equal(typeof injectionOffset(head, 'complete'), 'number', JSON.stringify(head));
  }
});

test('the served script is named by its content, and its element carries the hash and the site’s nonce', () => {
  const source = 'console.log("frame");';
  const script = servedScript(source);
  const base64 = createHash('sha256').update(source).digest('base64');
  assert.match(script.path, /^\/\.webstudio\/frame-[0-9a-f]{32}\.js$/);
  assert.notEqual(servedScript(`${source}//`).path, script.path, 'another build is another address');
  assert.equal(script.body.toString('utf8'), source);
  assert.equal(script.hash, `'sha256-${base64}'`);
  assert.equal(script.element(undefined), `<script src="${script.path}" integrity="sha256-${base64}"></script>`);
  assert.equal(script.element('r4nd0m=='), `<script src="${script.path}" integrity="sha256-${base64}" nonce="r4nd0m=="></script>`);
});

test('a site’s nonce is read from the directive that governs scripts, and nothing that could end the attribute is one', () => {
  assert.equal(policyNonce(["img-src *; script-src 'self' 'nonce-r4nd0m=='"]), 'r4nd0m==');
  assert.equal(policyNonce(['img-src *', "default-src 'nonce-abc_-'"]), 'abc_-');
  assert.equal(policyNonce(["style-src 'nonce-forstyles'"]), undefined);
  assert.equal(policyNonce(['script-src \'nonce-a" onload="x\'']), undefined);
  assert.equal(policyNonce([]), undefined);
});

const HASH = "'sha256-abc='";
const ADDRESS = 'http://127.0.0.1:4000/.webstudio/frame-abc.js';
const SCRIPT = { address: ADDRESS, hash: HASH };
const OURS = `${ADDRESS} ${HASH}`;

test('a policy that forbids framing loses only that', () => {
  assert.equal(framablePolicy("frame-ancestors 'none'", SCRIPT), '');
  assert.equal(framablePolicy("img-src *; Frame-Ancestors 'self' https://a.example; object-src 'none'", SCRIPT), "img-src *; object-src 'none'");
});

test('a strict script policy gains the script’s address and hash, wherever scripts are governed', () => {
  assert.equal(framablePolicy("script-src 'self'", SCRIPT), `script-src 'self' ${OURS}`);
  assert.equal(framablePolicy("script-src 'none'", SCRIPT), `script-src ${OURS}`);
  assert.equal(
    framablePolicy("script-src 'self' 'nonce-r4nd0m'; script-src-elem 'self'", SCRIPT),
    `script-src 'self' 'nonce-r4nd0m' ${OURS}; script-src-elem 'self' ${OURS}`,
  );
  // No script directive: scripts fall back to default-src, so one is added with the fallback's sources.
  assert.equal(framablePolicy("default-src 'self'; img-src data:", SCRIPT), `default-src 'self'; img-src data:; script-src 'self' ${OURS}`);
  assert.equal(framablePolicy("default-src 'none'", SCRIPT), `default-src 'none'; script-src ${OURS}`);
});

test('a policy that allows every inline script gains the address alone, since a hash would turn that off', () => {
  assert.equal(framablePolicy("script-src 'self' 'unsafe-inline'", SCRIPT), `script-src 'self' 'unsafe-inline' ${ADDRESS}`);
  assert.equal(
    framablePolicy("default-src 'self' 'unsafe-inline'", SCRIPT),
    `default-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' ${ADDRESS}`,
  );
  // Beside a nonce, 'unsafe-inline' is already ignored by the browser: the hash is needed.
  assert.equal(framablePolicy("script-src 'unsafe-inline' 'nonce-x'", SCRIPT), `script-src 'unsafe-inline' 'nonce-x' ${OURS}`);
  // A policy that says nothing of scripts governs none.
  assert.equal(framablePolicy('img-src *', SCRIPT), 'img-src *');
});

test('a component preview loses its style modules and keeps its styles and every other script', () => {
  const style = '<style data-vite-dev-id="/src/a.astro">h1 { color: red }</style>';
  const kept = '<script type="module" src="/@vite/client"></script><script type="module" src="/src/a.astro?astro&type=script&index=0&lang.ts"></script>';
  const module = '<script type="module" src="/src/a.astro?astro&type=style&index=0&lang.css"></script>';
  assert.equal(withoutStyleModules(`${style}${module}\n  ${kept}${module}`), `${style}${kept}`);
  assert.equal(isComponentPreview('/__avb/preview?c=Card'), true);
  assert.equal(isComponentPreview('/docs/__avb/preview/?c=Card'), true);
  assert.equal(isComponentPreview('/blog/__avb/previews'), false);
  assert.equal(isComponentPreview('/?next=/__avb/preview/x'), false);
});
