// Goal: a new version is found, checked, and put in place whole at the next launch; a bad one changes nothing.
// Method: a feed and an archive served from this computer, a small app folder in a temporary folder, and the real `tar`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { applyStagedUpdate, discardPreviousVersion, rollBackUpdate } from '../../../desktop/launcher/applyUpdate.mts';
import { publicKeyOf, signUpdate } from '../../../desktop/update/signature.ts';
import { createUpdates, isNewer, parseFeed, type UpdateEvent, type Updates } from '../../../desktop/update/updates.ts';
import type { UpdateEvent as InterfaceUpdateEvent } from '../../../shared/ipc/updateState.ts';

const PLATFORM = `${process.platform}-${process.arch}`;

interface World {
  readonly folder: string;
  readonly app: string;
  readonly updates: Updates;
  readonly events: readonly UpdateEvent[];
  readonly restarts: () => number;
}

function writeApp(folder: string, version: string): void {
  fs.mkdirSync(folder, { recursive: true });
  const manifest = { version, server: ['./server'], launcher: ['./launcher'], shell: './shell', shellConfig: './config', icon: './icon' };
  fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify(manifest));
}

const versionIn = (app: string): string => String(Reflect.get(Object(JSON.parse(fs.readFileSync(path.join(app, 'app.json'), 'utf8'))), 'version'));

const privateKeyPem = (): string => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
/** The release's key, and somebody else's. */
const RELEASE_KEY = privateKeyPem();
const OTHER_KEY = privateKeyPem();
const PUBLIC_KEY = publicKeyOf(RELEASE_KEY);

/** Where each world's feed is, for a second updater over the same app folder. */
const feedUrlOf = new Map<string, string>();

/** An installed 1.0.0, and a feed that offers `offered` with an archive that holds `archived`. */
async function world(offered: string, options: { readonly archived?: string; readonly sha512?: string; readonly key?: string } = {}): Promise<World> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-update-'));
  const app = path.join(folder, 'webstudio');
  writeApp(app, '1.0.0');
  const next = path.join(folder, 'feed', 'webstudio-next');
  writeApp(next, options.archived ?? offered);
  execFileSync('tar', ['-czf', path.join(folder, 'next.tar.gz'), '-C', path.dirname(next), path.basename(next)]);
  const archive = fs.readFileSync(path.join(folder, 'next.tar.gz'));
  const sha512 = options.sha512 ?? createHash('sha512').update(archive).digest('hex');
  const signature = signUpdate(options.key ?? RELEASE_KEY, { version: offered, platform: PLATFORM, sha512 });
  const server = http.createServer((request, response) => {
    const feed = JSON.stringify({ version: offered, files: { [PLATFORM]: { url: 'next.tar.gz', sha512, signature } } });
    response.end(request.url === '/latest.json' ? feed : archive);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  feedUrlOf.set(app, `http://127.0.0.1:${port}/latest.json`);
  const events: UpdateEvent[] = [];
  let restartCount = 0;
  const updates = createUpdates({
    appFolder: app,
    version: '1.0.0',
    feedUrl: `http://127.0.0.1:${port}/latest.json`,
    publicKey: PUBLIC_KEY,
    send: (event) => events.push(event),
    restart: () => (restartCount += 1),
  });
  return { folder, app, updates, events, restarts: () => restartCount };
}

test('a newer version is downloaded, waits for the restart, and replaces the whole folder', async () => {
  const { app, folder, updates, events, restarts } = await world('1.0.1');
  updates.act('install');
  assert.equal(restarts(), 0, 'there is nothing to install yet');
  await updates.checkFromMenu();
  assert.deepEqual(updates.current(), { kind: 'ready', version: '1.0.1' });
  assert.deepEqual(events[0]?.state, { kind: 'downloading', version: '1.0.1', progress: { transferredBytes: 0, totalBytes: undefined, percent: 0 } });
  assert.deepEqual(events.at(-1), { state: { kind: 'ready', version: '1.0.1' }, reveal: true });
  assert.equal(versionIn(app), '1.0.0', 'the running version is not touched');
  updates.act('install');
  assert.equal(restarts(), 1);

  assert.equal(applyStagedUpdate(app), 'applied');
  assert.equal(versionIn(app), '1.0.1');
  assert.equal(versionIn(`${app}.previous`), '1.0.0', 'kept until the new one has started');
  discardPreviousVersion(app);
  assert.equal(applyStagedUpdate(app), 'none', 'it is applied once');
  assert.deepEqual(fs.readdirSync(folder).sort(), ['feed', 'next.tar.gz', 'webstudio']);
});

test('the menu’s check always answers', async () => {
  const { updates, events } = await world('1.0.0');
  await updates.checkFromMenu();
  assert.deepEqual(events, [{ state: { kind: 'notice', notice: 'latest', version: '1.0.0' }, reveal: true }]);
  const seen: UpdateEvent[] = [];
  const development = { appFolder: undefined, version: '1.0.0', feedUrl: '', publicKey: undefined, restart: () => undefined };
  await createUpdates({ ...development, send: (event) => seen.push(event) }).checkFromMenu();
  assert.deepEqual(seen[0]?.state, { kind: 'notice', notice: 'development', version: '1.0.0' });
});

test('a download that is not what the feed promised is dropped', async () => {
  for (const options of [{ sha512: 'a'.repeat(128) }, { archived: '0.9.0' }]) {
    const { app, updates, events } = await world('1.0.1', options);
    await updates.checkFromMenu();
    const last = events.at(-1)?.state;
    assert.ok(last?.kind === 'error' && last.stage === 'download', JSON.stringify(last));
    assert.deepEqual(updates.current(), { kind: 'idle' });
    assert.equal(fs.existsSync(`${app}.update`), false);
    assert.equal(applyStagedUpdate(app), 'none');
    assert.equal(versionIn(app), '1.0.0');
  }
});

test('a damaged update does not stop the version that is here', async () => {
  const { app } = await world('1.0.1');
  fs.mkdirSync(path.join(`${app}.update`, 'ready'), { recursive: true });
  assert.equal(applyStagedUpdate(app), 'none');
  assert.equal(versionIn(app), '1.0.0');
  assert.equal(fs.existsSync(`${app}.update`), false, 'or every launch would try it again');
});

test('a feed signed by another key is refused before anything is downloaded', async () => {
  const { app, updates, events } = await world('1.0.1', { key: OTHER_KEY });
  await updates.checkFromMenu();
  const last = events.at(-1)?.state;
  assert.ok(last?.kind === 'error' && last.stage === 'check' && /not signed/.test(last.detail), JSON.stringify(last));
  assert.equal(events.length, 1, 'no download was started');
  assert.equal(fs.existsSync(`${app}.update`), false);
});

test('a version that was rolled back is not downloaded again', async () => {
  const { app, updates, events } = await world('1.0.1');
  await updates.checkFromMenu();
  assert.equal(applyStagedUpdate(app), 'applied');
  assert.equal(rollBackUpdate(app), 'rolledBack');
  assert.equal(versionIn(app), '1.0.0');
  assert.equal(rollBackUpdate(app), 'none', 'there is nothing further to go back to');

  const seen: UpdateEvent[] = [];
  const next = createUpdates({
    appFolder: app,
    version: '1.0.0',
    feedUrl: feedUrlOf.get(app) ?? '',
    publicKey: PUBLIC_KEY,
    send: (event) => seen.push(event),
    restart: () => undefined,
  });
  await next.checkFromMenu();
  assert.deepEqual(
    seen.map((event) => event.state.kind),
    ['notice'],
  );
  assert.equal(events.at(-1)?.state.kind, 'ready');
});

test('a feed is read strictly', () => {
  const sha512 = 'a'.repeat(128);
  const signed = (version: string): string => signUpdate(RELEASE_KEY, { version, platform: 'linux-x64', sha512 });
  const file = { url: 'a.tar.gz', sha512, signature: signed('1.2.3') };
  const feed = (version: unknown, entry: unknown): unknown => ({ version, files: { 'linux-x64': entry } });
  const expected = { platform: 'linux-x64', publicKey: PUBLIC_KEY };
  const address = 'https://example.com/latest.json';
  assert.equal(parseFeed(feed('1.2.3', file), address, expected).url, 'https://example.com/a.tar.gz');
  assert.throws(() => parseFeed(feed('1.2.3', file), address, { ...expected, platform: 'win32-x64' }), /no version for win32-x64/);
  assert.throws(() => parseFeed(feed('1.2.3', file), 'http://example.com/latest.json', expected), /secure/);
  assert.throws(() => parseFeed(feed('../../x', file), address, expected), /damaged/);
  assert.throws(() => parseFeed(feed('1.2.3', { ...file, sha512: 'abc' }), address, expected), /damaged/);
  // A signature covers one version, one system and one archive.
  assert.throws(() => parseFeed(feed('1.2.4', file), address, expected), /not signed/);
  assert.throws(() => parseFeed(feed('1.2.3', { ...file, sha512: 'b'.repeat(128) }), address, expected), /not signed/);
  assert.throws(() => parseFeed(feed('1.2.3', { ...file, signature: undefined }), address, expected), /not signed/);
  assert.throws(() => parseFeed(feed('1.2.3', file), address, { ...expected, publicKey: undefined }), /no key/);
});

test('versions are compared as numbers', () => {
  assert.ok(isNewer('1.4.10', '1.4.9'));
  assert.ok(isNewer('2.0.0', '1.99.99'));
  assert.equal(isNewer('1.4.9', '1.4.9'), false);
  assert.equal(isNewer('1.4.9', '1.5.0'), false);
});

test('the update popup understands every event as it is', () => {
  // A type test: it fails to compile when the two shapes drift apart.
  const accept = (event: UpdateEvent): InterfaceUpdateEvent => event;
  assert.equal(accept({ state: { kind: 'idle' }, reveal: false }).reveal, false);
});
