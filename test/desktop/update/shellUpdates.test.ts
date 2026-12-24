// Goal: a new version is found, checked, and put in place whole at the next launch; a bad one changes nothing.
// Method: a feed and an archive served from this computer, a small app folder in a temporary folder, and the real `tar`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { applyStagedUpdate, discardPreviousVersion } from '../../../desktop/launcher/applyUpdate.mts';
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

/** An installed 1.0.0, and a feed that offers `offered` with an archive that holds `archived`. */
async function world(offered: string, options: { readonly archived?: string; readonly sha512?: string } = {}): Promise<World> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-update-'));
  const app = path.join(folder, 'stacki');
  writeApp(app, '1.0.0');
  const next = path.join(folder, 'feed', 'stacki-next');
  writeApp(next, options.archived ?? offered);
  execFileSync('tar', ['-czf', path.join(folder, 'next.tar.gz'), '-C', path.dirname(next), path.basename(next)]);
  const archive = fs.readFileSync(path.join(folder, 'next.tar.gz'));
  const sha512 = options.sha512 ?? createHash('sha512').update(archive).digest('hex');
  const server = http.createServer((request, response) => {
    const feed = JSON.stringify({ version: offered, files: { [PLATFORM]: { url: 'next.tar.gz', sha512 } } });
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
  const events: UpdateEvent[] = [];
  let restartCount = 0;
  const updates = createUpdates({
    appFolder: app,
    version: '1.0.0',
    feedUrl: `http://127.0.0.1:${port}/latest.json`,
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
  assert.deepEqual(fs.readdirSync(folder).sort(), ['feed', 'next.tar.gz', 'stacki']);
});

test('the menu’s check always answers', async () => {
  const { updates, events } = await world('1.0.0');
  await updates.checkFromMenu();
  assert.deepEqual(events, [{ state: { kind: 'notice', notice: 'latest', version: '1.0.0' }, reveal: true }]);
  const seen: UpdateEvent[] = [];
  await createUpdates({ appFolder: undefined, version: '1.0.0', feedUrl: '', send: (event) => seen.push(event), restart: () => undefined }).checkFromMenu();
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

test('a feed is read strictly', () => {
  const file = { url: 'a.tar.gz', sha512: 'a'.repeat(128) };
  const feed = (version: unknown, entry: unknown): unknown => ({ version, files: { 'linux-x64': entry } });
  assert.equal(parseFeed(feed('1.2.3', file), 'https://example.com/latest.json', 'linux-x64').url, 'https://example.com/a.tar.gz');
  assert.throws(() => parseFeed(feed('1.2.3', file), 'https://example.com/latest.json', 'win32-x64'), /no version for win32-x64/);
  assert.throws(() => parseFeed(feed('1.2.3', file), 'http://example.com/latest.json', 'linux-x64'), /secure/);
  assert.throws(() => parseFeed(feed('../../x', file), 'https://example.com/latest.json', 'linux-x64'), /damaged/);
  assert.throws(() => parseFeed(feed('1.2.3', { ...file, sha512: 'abc' }), 'https://example.com/latest.json', 'linux-x64'), /damaged/);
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
