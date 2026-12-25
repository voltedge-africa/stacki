// Goal: the server answers only this computer's browser, on its own page, with this launch's session: a wrong
// Host, another page's Origin, a request the browser marks as coming from elsewhere, a missing or wrong cookie, a
// used link, and another app's signature are each refused.
// Method: the access rules from the build with a counter for randomness, so every secret is known, against the
// headers a browser sends in each case.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { createLaunchAccess, isOwnHost } from '#dist/electron/http/localAccess.js';

const PORT = 47_610;

/** Secrets that differ and are known: the first is all 01, the second all 02, and so on. */
function counted(): (bytes: number) => Buffer {
  let made = 0;
  return (bytes) => {
    made += 1;
    return Buffer.alloc(bytes, made);
  };
}

const own = { host: `127.0.0.1:${String(PORT)}` };

test('the Host header names this server on loopback, by its port', () => {
  for (const host of [`127.0.0.1:${String(PORT)}`, `localhost:${String(PORT)}`, `LOCALHOST:${String(PORT)}`, `[::1]:${String(PORT)}`]) {
    assert.equal(isOwnHost(host, PORT), true, host);
  }
  for (const host of [
    undefined,
    '',
    '127.0.0.1',
    '127.0.0.1:80',
    `evil.example:${String(PORT)}`,
    `127.0.0.1.evil.example:${String(PORT)}`,
    `10.0.0.5:${String(PORT)}`,
  ]) {
    assert.equal(isOwnHost(host, PORT), false, String(host));
  }
});

test("a request passes from this server's own page and from the person, and from nowhere else", () => {
  const access = createLaunchAccess(PORT, counted());
  const origin = `http://127.0.0.1:${String(PORT)}`;
  // The person: an address typed or a link opened from another program. No Origin; the browser says `none`.
  assert.equal(access.fromOwnPage('GET', { ...own, 'sec-fetch-site': 'none' }, 'own-origin'), true);
  // The page's own script and its own socket.
  assert.equal(access.fromOwnPage('POST', { ...own, origin, 'sec-fetch-site': 'same-origin' }, 'own-origin'), true);
  // A program that is not a browser sends neither header; what it may do is decided by the session.
  assert.equal(access.fromOwnPage('GET', own, 'own-origin'), true);

  assert.equal(access.fromOwnPage('GET', { host: `evil.example:${String(PORT)}` }, 'own-origin'), false, 'another name for this computer');
  assert.equal(access.fromOwnPage('GET', { ...own, origin: 'https://evil.example' }, 'own-origin'), false, "another site's page");
  assert.equal(access.fromOwnPage('GET', { ...own, origin: 'null' }, 'own-origin'), false, 'a sandboxed frame');
  assert.equal(access.fromOwnPage('GET', { ...own, 'sec-fetch-site': 'cross-site' }, 'own-origin'), false, "a link on another site's page");
  assert.equal(access.fromOwnPage('POST', own, 'own-origin'), false, 'a change that does not say where it comes from');
});

test('the previewed site, another port of this host, reaches only what is opened to it', () => {
  const access = createLaunchAccess(PORT, counted());
  const site = 'http://127.0.0.1:47611';
  // Its page's script calling a route, or opening the socket: the Origin is not ours.
  assert.equal(access.fromOwnPage('GET', { ...own, origin: site, 'sec-fetch-site': 'same-site' }, 'own-origin'), false);
  assert.equal(access.fromOwnPage('GET', { ...own, origin: site, 'sec-fetch-site': 'same-site' }, 'own-site'), false);
  // A picture in its page carries no Origin; the browser still says it is not our page.
  assert.equal(access.fromOwnPage('GET', { ...own, 'sec-fetch-site': 'same-site' }, 'own-origin'), false);
  // The one route opened to it: a project file shown in the canvas.
  assert.equal(access.fromOwnPage('GET', { ...own, 'sec-fetch-site': 'same-site' }, 'own-site'), true);
});

test('a launch link works once, and gives a session only its own cookie proves', () => {
  const access = createLaunchAccess(PORT, counted());
  const first = access.linkToken();
  assert.equal(access.claimLink('not the token'), false);
  assert.equal(access.claimLink(''), false);
  assert.equal(access.claimLink(first), true);
  assert.equal(access.claimLink(first), false, 'a used link');
  assert.notEqual(access.linkToken(), first, 'the next link is a new one');

  const [cookie = ''] = access.sessionCookies('tab');
  assert.match(cookie, /^stacki-session-47610=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  const pair = cookie.split(';')[0] ?? '';
  assert.equal(access.hasSession({ cookie: pair }), true);
  assert.equal(access.hasSession({ cookie: `theme=dark; ${pair}; other=1` }), true);
  assert.equal(access.hasSession({}), false);
  assert.equal(access.hasSession({ cookie: 'stacki-session-47610=' }), false);
  assert.equal(access.hasSession({ cookie: `stacki-session-47610=${'0'.repeat(64)}` }), false);
  // Another server on this computer has another port, so another cookie: neither overwrites the other.
  assert.equal(access.hasSession({ cookie: pair.replace('47610', '47999') }), false);
  assert.equal(createLaunchAccess(47_999, counted()).cookieName, 'stacki-session-47999');
});

test('a later launch proves itself with the hand-off token, which is not the link', () => {
  const access = createLaunchAccess(PORT, counted());
  assert.notEqual(access.handOffToken, access.linkToken());
  assert.equal(access.isHandOff({ authorization: `Bearer ${access.handOffToken}` }), true);
  assert.equal(access.isHandOff({ authorization: `Bearer ${access.linkToken()}` }), false);
  assert.equal(access.isHandOff({ authorization: access.handOffToken }), false);
  assert.equal(access.isHandOff({}), false);
});

test("an app's signature opens that app's files and no other's, and is this launch's alone", () => {
  const access = createLaunchAccess(PORT, counted());
  const signature = access.signApp('heat-map');
  assert.match(signature, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(access.isAppSignature('heat-map', signature), true);
  assert.equal(access.isAppSignature('other-app', signature), false);
  assert.equal(access.isAppSignature('heat-map', ''), false);
  const another = createLaunchAccess(PORT);
  assert.equal(another.isAppSignature('heat-map', signature), false, 'another launch has another key');
});
