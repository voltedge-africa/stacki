// Goal: the server answers only this computer's browser, on its own page, with a session a launch link gave: a
// wrong Host, another page's Origin, a request the browser marks as coming from elsewhere, a missing or wrong
// cookie, a used link, and another app's signature are each refused. A session and an app's signed address
// outlive the launch when the secret they are made from is kept (sessionSecret.ts), never the launch link or the
// hand-off token; signing out ends every session and every signed address. The secret's file is the person's
// alone, sealed where a seal is to be had, and one that cannot be read or written costs only the restart.
// Method: the access rules from the build with a counter for randomness, so every secret is known, against the
// headers a browser sends in each case; the secret's file in a temporary folder, with stand-in seals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { createLaunchAccess, isOwnHost } from '#dist/electron/http/localAccess.js';
import { openSessionSecret, type SessionSeal } from '#dist/electron/http/sessionSecret.js';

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

test('a server other computers open answers to the one name it was given, under the scheme in front of it', () => {
  const named = `Workstation.example.ts.net:${String(PORT)}`;
  assert.equal(isOwnHost(named, PORT, 'workstation.example.ts.net'), true);
  assert.equal(isOwnHost(`127.0.0.1:${String(PORT)}`, PORT, 'workstation.example.ts.net'), true, 'this computer still reaches it on loopback');
  assert.equal(isOwnHost(`evil.example:${String(PORT)}`, PORT, 'workstation.example.ts.net'), false);
  assert.equal(isOwnHost('workstation.example.ts.net', PORT, 'workstation.example.ts.net'), false, 'the port is part of the name');

  const plain = createLaunchAccess(PORT, { random: counted(), publicName: 'workstation.example.ts.net' });
  const secure = createLaunchAccess(PORT, { random: counted(), publicName: 'workstation.example.ts.net', https: true });
  const host = { host: `workstation.example.ts.net:${String(PORT)}` };
  const post = (access: typeof plain, origin: string, from: { readonly host: string } = host): boolean =>
    access.fromOwnPage('POST', { ...from, origin, 'sec-fetch-site': 'same-origin' }, 'own-origin');
  assert.equal(post(plain, `http://workstation.example.ts.net:${String(PORT)}`), true);
  assert.equal(post(plain, `https://workstation.example.ts.net:${String(PORT)}`), false, 'nothing in front adds HTTPS');
  assert.equal(post(secure, `https://workstation.example.ts.net:${String(PORT)}`), true);
  assert.equal(post(secure, `http://workstation.example.ts.net:${String(PORT)}`), false, 'by its public name the page is HTTPS');
  assert.equal(post(secure, `http://127.0.0.1:${String(PORT)}`, own), true, 'loopback stays plain http');
  assert.equal(post(secure, `https://evil.example:${String(PORT)}`), false);

  // The key another computer's desktop app holds: none unless the server was given one.
  const keyed = createLaunchAccess(PORT, { random: counted(), clientKey: 'the key' });
  assert.equal(keyed.isClient({ authorization: 'Bearer the key' }), true);
  assert.equal(keyed.isClient({ authorization: 'Bearer another' }), false);
  assert.equal(plain.isClient({ authorization: 'Bearer ' }), false);
  assert.equal(plain.isClient({ authorization: 'Bearer undefined' }), false);
});

test("a request passes from this server's own page and from the person, and from nowhere else", () => {
  const access = createLaunchAccess(PORT, { random: counted() });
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
  const access = createLaunchAccess(PORT, { random: counted() });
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
  const access = createLaunchAccess(PORT, { random: counted() });
  const first = access.linkToken();
  assert.equal(access.claimLink('not the token'), false);
  assert.equal(access.claimLink(''), false);
  assert.equal(access.claimLink(first), true);
  assert.equal(access.claimLink(first), false, 'a used link');
  assert.notEqual(access.linkToken(), first, 'the next link is a new one');

  const [cookie = ''] = access.sessionCookies('tab');
  assert.match(cookie, /^webstudio-session-47610=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  const pair = cookie.split(';')[0] ?? '';
  assert.equal(access.hasSession({ cookie: pair }), true);
  assert.equal(access.hasSession({ cookie: `theme=dark; ${pair}; other=1` }), true);
  assert.equal(access.hasSession({}), false);
  assert.equal(access.hasSession({ cookie: 'webstudio-session-47610=' }), false);
  assert.equal(access.hasSession({ cookie: `webstudio-session-47610=${'0'.repeat(64)}` }), false);
  // Another server on this computer has another port, so another cookie: neither overwrites the other.
  assert.equal(access.hasSession({ cookie: pair.replace('47610', '47999') }), false);
  assert.equal(createLaunchAccess(47_999, { random: counted() }).cookieName, 'webstudio-session-47999');
});

test('a later launch proves itself with the hand-off token, which is not the link', () => {
  const access = createLaunchAccess(PORT, { random: counted() });
  assert.notEqual(access.handOffToken, access.linkToken());
  assert.equal(access.isHandOff({ authorization: `Bearer ${access.handOffToken}` }), true);
  assert.equal(access.isHandOff({ authorization: `Bearer ${access.linkToken()}` }), false);
  assert.equal(access.isHandOff({ authorization: access.handOffToken }), false);
  assert.equal(access.isHandOff({}), false);
});

test("an app's signature opens that app's files and no other's, and is this launch's alone", () => {
  const access = createLaunchAccess(PORT, { random: counted() });
  const signature = access.signApp('heat-map');
  assert.match(signature, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(access.isAppSignature('heat-map', signature), true);
  assert.equal(access.isAppSignature('other-app', signature), false);
  assert.equal(access.isAppSignature('heat-map', ''), false);
  const another = createLaunchAccess(PORT);
  assert.equal(another.isAppSignature('heat-map', signature), false, 'another launch has another key');
});

/** A seal that can be told from no seal: what it sealed is reversed, and it opens only what it sealed. */
const reversing: SessionSeal = {
  available: () => true,
  encrypt: (text) => Buffer.from(`sealed:${[...text].reverse().join('')}`, 'utf8'),
  decrypt: (data) => {
    const text = data.toString('utf8');
    if (!text.startsWith('sealed:')) {
      throw new Error('not sealed by this seal');
    }
    return [...text.slice('sealed:'.length)].reverse().join('');
  },
};
const noSeal: SessionSeal = {
  available: () => false,
  encrypt: () => assert.fail('nothing is sealed where no seal is available'),
  decrypt: () => assert.fail('nothing is opened where no seal is available'),
};

function dataFolder(context: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-session-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const sessionPair = (access: ReturnType<typeof createLaunchAccess>): string => (access.sessionCookies('tab')[0] ?? '').split(';')[0] ?? '';

test('a session and an app link outlive the launch when their secret is kept; the launch link and the hand-off token never do', (context) => {
  const userData = dataFolder(context);
  const first = createLaunchAccess(PORT, { kept: openSessionSecret({ userData, seal: reversing }) });
  const cookie = sessionPair(first);
  const signature = first.signApp('heat-map');

  // The server is started again: the same data folder, the same port.
  const second = createLaunchAccess(PORT, { kept: openSessionSecret({ userData, seal: reversing }) });
  assert.equal(second.hasSession({ cookie }), true, 'the page left open is still signed in');
  assert.equal(second.isAppSignature('heat-map', signature), true, "its app frame's address still holds");
  assert.equal(second.claimLink(first.linkToken()), false, 'first contact is the new launch’s own link');
  assert.equal(second.isHandOff({ authorization: `Bearer ${first.handOffToken}` }), false);
  assert.notEqual(cookie.split('=')[1], signature, 'the session does not tell the app key');

  // Another port of the same data folder is another server: its session is its own.
  const elsewhere = createLaunchAccess(47_999, { kept: openSessionSecret({ userData, seal: reversing }) });
  assert.notEqual(sessionPair(elsewhere).split('=')[1], cookie.split('=')[1]);
  // A launch with no kept secret, as before this file existed, knows nobody.
  assert.equal(createLaunchAccess(PORT).hasSession({ cookie }), false);
});

test('signing out ends every session and signed address, now and after a restart, and takes the cookies back', (context) => {
  const userData = dataFolder(context);
  const access = createLaunchAccess(PORT, { kept: openSessionSecret({ userData, seal: reversing }) });
  const cookie = sessionPair(access);
  const signature = access.signApp('heat-map');

  const taken = access.endSessions();
  assert.deepEqual(taken, [
    'webstudio-session-47610=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    'webstudio-client-47610=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
  ]);
  assert.equal(access.hasSession({ cookie }), false);
  assert.equal(access.isAppSignature('heat-map', signature), false);
  // The next link gives a session that works, and it is another one.
  const next = sessionPair(access);
  assert.notEqual(next, cookie);
  assert.equal(access.hasSession({ cookie: next }), true);

  const restarted = createLaunchAccess(PORT, { kept: openSessionSecret({ userData, seal: reversing }) });
  assert.equal(restarted.hasSession({ cookie }), false, 'the old secret is not on the disk any more');
  assert.equal(restarted.hasSession({ cookie: next }), true);

  // Without a kept secret, signing out still ends the launch's sessions.
  const unkept = createLaunchAccess(PORT, { random: counted() });
  const unkeptCookie = sessionPair(unkept);
  unkept.endSessions();
  assert.equal(unkept.hasSession({ cookie: unkeptCookie }), false);
});

// Windows has no file modes: there the profile folder is what keeps the file private.
test.skipIf(process.platform === 'win32')("the secret's file is the person's alone, sealed where a seal is to be had", (context) => {
  const userData = dataFolder(context);
  const file = path.join(userData, 'session-secret.json');
  const secret = openSessionSecret({ userData, seal: reversing }).current();
  assert.equal(secret.length, 32);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const sealed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(typeof sealed === 'object' && sealed !== null);
  assert.deepEqual(Object.keys(sealed), ['format', 'sealed']);
  assert.equal(fs.readFileSync(file, 'utf8').includes(secret.toString('base64')), false, 'the secret itself is not in the file');
  assert.deepEqual(fs.readdirSync(userData), ['session-secret.json'], 'nothing is left beside it');

  // A copy brought back readable by others is made private again when it is read.
  fs.chmodSync(file, 0o644);
  assert.deepEqual(openSessionSecret({ userData, seal: reversing }).current(), secret);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // Where nothing can be sealed (a locked keyring) the file's mode is the protection, as it is for the key file.
  const bare = dataFolder(context);
  const plain = openSessionSecret({ userData: bare, seal: noSeal }).current();
  assert.equal(fs.statSync(path.join(bare, 'session-secret.json')).mode & 0o777, 0o600);
  assert.deepEqual(openSessionSecret({ userData: bare, seal: noSeal }).current(), plain);
});

test('a secret that cannot be read is replaced, and one that cannot be kept lasts the launch', (context) => {
  const userData = dataFolder(context);
  const file = path.join(userData, 'session-secret.json');
  const first = openSessionSecret({ userData, seal: reversing }).current();
  for (const damaged of ['not json', '{"format":2,"plain":"AAAA"}', '{"format":1,"plain":"c2hvcnQ="}', '{"format":1,"sealed":"bm90IHNlYWxlZA=="}', '[]']) {
    fs.writeFileSync(file, damaged);
    const replaced = openSessionSecret({ userData, seal: reversing }).current();
    assert.equal(replaced.length, 32, damaged);
    assert.notDeepEqual(replaced, first, damaged);
    assert.deepEqual(openSessionSecret({ userData, seal: reversing }).current(), replaced, 'and the new one is kept');
  }
  // Sealed while a seal was there, read while it is not (the keyring is locked now): not readable, so replaced.
  const sealedOnce = openSessionSecret({ userData, seal: reversing }).current();
  assert.notDeepEqual(openSessionSecret({ userData, seal: noSeal }).current(), sealedOnce);

  // A data folder that cannot be written (here: its place is taken by a file) costs the restart and nothing else.
  const blocked = path.join(userData, 'a-file');
  fs.writeFileSync(blocked, '');
  const warned: unknown[][] = [];
  const realWarn = console.warn;
  console.warn = (...told: unknown[]) => void warned.push(told);
  context.onTestFinished(() => {
    console.warn = realWarn;
  });
  const unkept = openSessionSecret({ userData: blocked, seal: reversing });
  assert.equal(unkept.current().length, 32);
  assert.deepEqual(unkept.current(), unkept.current(), 'one secret for the launch');
  assert.equal(warned.length, 1, 'and it is said once, in the log');
  const before = unkept.current();
  const rotated = unkept.rotate();
  assert.notDeepEqual(rotated, before);
  assert.deepEqual(unkept.current(), rotated, 'signing out still makes a new one');
});
