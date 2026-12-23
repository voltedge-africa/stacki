// Goal: a Studio on a person's own machine, which has no sign-in, answers only at the addresses and to the machines it
// was told to. Method: the settings, the request check and the peer check are called directly with good and bad values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { localRequestAllowed, parseLocalAccess, requestOrigin, trustedPeer } from '../src/server/localAccess';

const TAILNET = 'https://machine.example.ts.net';
const allowed = (headers: Readonly<Record<string, string>>, origins: readonly string[] = [TAILNET]) => localRequestAllowed({ headers }, 4350, origins);

test('unset settings keep Studio on this machine', () => {
  assert.deepEqual(parseLocalAccess({}), { host: '127.0.0.1', origins: [] });
});

test('settings are read, trimmed and normalized', () => {
  const access = parseLocalAccess({ STUDIO_HOST: '0.0.0.0', STUDIO_ALLOWED_ORIGINS: ` ${TAILNET}/ , http://machine:4350,` });
  assert.deepEqual(access, { host: '0.0.0.0', origins: [TAILNET, 'http://machine:4350'] });
});

test('a setting that cannot be honoured is refused', () => {
  assert.throws(() => parseLocalAccess({ STUDIO_HOST: 'example.com' }), /STUDIO_HOST must be one of/);
  for (const value of ['*', 'machine.ts.net', 'ftp://machine', `${TAILNET}/studio`, 'https://user:key@machine', 'null']) {
    assert.throws(() => parseLocalAccess({ STUDIO_ALLOWED_ORIGINS: value }), /expected an address like/, value);
  }
  const many = Array.from({ length: 17 }, (_, index) => `http://machine${index}`).join(',');
  assert.throws(() => parseLocalAccess({ STUDIO_ALLOWED_ORIGINS: many }), /at most 16/);
});

test('a request is allowed at localhost and at a named address only', () => {
  assert.equal(allowed({ host: 'localhost:4350' }), true);
  assert.equal(allowed({ host: '127.0.0.1:4350', origin: 'http://127.0.0.1:4350' }), true);
  assert.equal(allowed({ host: 'machine.example.ts.net', origin: TAILNET }), true);
  assert.equal(allowed({ host: 'machine.example.ts.net' }, []), false);
  assert.equal(allowed({ host: 'localhost:9999' }), false);
  assert.equal(allowed({ host: 'machine.example.ts.net.evil.test' }), false);
  assert.equal(allowed({}), false);
});

test('a page at another address cannot send requests', () => {
  assert.equal(allowed({ host: 'machine.example.ts.net', origin: 'https://evil.test' }), false);
  // The same name over plain http is another origin, and so is one allowed address calling the other.
  assert.equal(allowed({ host: 'machine.example.ts.net', origin: 'http://machine.example.ts.net' }), false);
  assert.equal(allowed({ host: 'localhost:4350', origin: TAILNET }), false);
});

test('the preview keeps the scheme the browser used', () => {
  assert.equal(requestOrigin({ headers: { host: 'machine.example.ts.net' } }, 4350, [TAILNET]), TAILNET);
  assert.equal(requestOrigin({ headers: { host: 'localhost:4350' } }, 4350, [TAILNET]), 'http://localhost:4350');
});

test('only this machine and the tailnet may connect', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.64.0.1', '100.127.255.254', '::ffff:100.90.1.2', 'fd7a:115c:a1e0::1']) {
    assert.equal(trustedPeer(address), true, address);
  }
  for (const address of ['10.3.100.7', '192.168.1.5', '100.63.255.255', '100.128.0.1', '::ffff:10.3.100.7', 'fd7a:115c:a1e1::1', '', undefined]) {
    assert.equal(trustedPeer(address), false, String(address));
  }
});
