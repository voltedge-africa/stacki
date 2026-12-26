// Goal: the desktop app's server takes signed updates: a build that names a feed and a key looks shortly after it has
// started and puts a newer version beside the app, a build that names neither says so once and loads no updater, and
// the real launcher and server do it end to end.
// Method: a feed and an archive served from this computer and an app folder in a temporary folder. The stub is driven
// with a clock of the test's own; the end-to-end run is the launcher around the built server and a stub shell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { createShellUpdates, type ShellUpdates } from '#dist/electron/app/shellUpdates.js';
import type { UpdateEvent } from '../../../desktop/update/updates.ts';
import { publicKeyOf, signUpdate } from '../../../desktop/update/signature.ts';
import { DesktopRun } from '../../helpers/desktopRun.ts';
import { repoPath } from '../../helpers/sources.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const posix = test.skipIf(process.platform === 'win32');
const PLATFORM = `${process.platform}-${process.arch}`;
const KEY = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

/** A feed on this computer that offers `version`, signed with the release's key; answers its address. */
async function feed(version: string): Promise<string> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-feed-'));
  const next = path.join(folder, 'webstudio-next');
  fs.mkdirSync(next);
  const manifest = { version, server: ['./server'], launcher: ['./launcher'], shell: './shell', shellConfig: './config', icon: './icon' };
  fs.writeFileSync(path.join(next, 'app.json'), JSON.stringify(manifest));
  execFileSync('tar', ['-czf', path.join(folder, 'next.tar.gz'), '-C', folder, 'webstudio-next']);
  const archive = fs.readFileSync(path.join(folder, 'next.tar.gz'));
  const sha512 = createHash('sha512').update(archive).digest('hex');
  const signature = signUpdate(KEY, { version, platform: PLATFORM, sha512 });
  const server = http.createServer((request, response) => {
    const listed = JSON.stringify({ version, files: { [PLATFORM]: { url: 'next.tar.gz', sha512, signature } } });
    response.end(request.url === '/latest.json' ? listed : archive);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const address = server.address();
  return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}/latest.json`;
}

interface Stub {
  readonly updates: ShellUpdates;
  readonly events: readonly UpdateEvent[];
  readonly lines: readonly string[];
  readonly loads: () => number;
  /** Runs what was scheduled. */
  readonly tick: () => void;
}

function stub(appFolder: string | undefined): Stub {
  const events: UpdateEvent[] = [];
  const lines: string[] = [];
  const scheduled: (() => void)[] = [];
  let loads = 0;
  const updates = createShellUpdates({
    appFolder,
    version: '1.0.0',
    send: (event) => events.push(event),
    restart: () => undefined,
    log: (line) => lines.push(line),
    schedule: (task) => {
      scheduled.push(task);
      return () => scheduled.splice(scheduled.indexOf(task), 1);
    },
    load: () => {
      loads += 1;
      return import('#dist/desktop/update/updates.js');
    },
  });
  onTestFinished(updates.stop);
  return { updates, events, lines, loads: () => loads, tick: () => scheduled.splice(0).forEach((task) => task()) };
}

function installed(entries: Readonly<Record<string, string>>): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-installed-'));
  onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const app = path.join(folder, 'webstudio');
  fs.mkdirSync(app);
  const manifest = { version: '1.0.0', server: ['./server'], launcher: ['./launcher'], shell: './shell', shellConfig: './config', icon: './icon', ...entries };
  fs.writeFileSync(path.join(app, 'app.json'), JSON.stringify(manifest));
  return app;
}

test('a build with a feed and a key loads the updater after the start and fetches the newer version', async () => {
  const app = installed({ updateKey: publicKeyOf(KEY), updateFeed: await feed('1.0.1') });
  const { updates, events, tick, loads, lines } = stub(app);
  updates.start();
  assert.equal(loads(), 0, 'nothing but the stub at the start');
  tick();
  await waitFor({ what: 'the new version is ready', read: () => updates.current().kind, until: (kind) => kind === 'ready' });
  assert.deepEqual(events.at(-1), { state: { kind: 'ready', version: '1.0.1' }, reveal: true });
  assert.ok(fs.existsSync(path.join(`${app}.update`, 'ready', 'app.json')));
  assert.deepEqual(lines, []);
});

test('a build without a key or without a feed takes no update, says so once and loads nothing', async () => {
  for (const entries of [{}, { updateKey: publicKeyOf(KEY) }, { updateFeed: await feed('1.0.1') }]) {
    const app = installed(entries);
    const { updates, events, tick, loads, lines } = stub(app);
    updates.start();
    tick();
    updates.act('retry');
    updates.act('retry');
    assert.equal(loads(), 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /takes no updates/);
    assert.deepEqual(events.at(-1)?.state, { kind: 'notice', notice: 'development', version: '1.0.0' });
    assert.ok(!fs.existsSync(`${app}.update`));
  }
});

test('a server nobody installed says nothing until it is asked', () => {
  const { updates, events, lines, tick } = stub(undefined);
  updates.start();
  tick();
  assert.deepEqual([events, lines], [[], []]);
});

posix('the launcher and the server put a signed update beside the app', async () => {
  const address = await feed('1.0.1');
  const desktop = new DesktopRun({ WEBSTUDIO_SECRET_KEY: 'file', WEBSTUDIO_FAKE_SHELL_CALLS: path.join(os.tmpdir(), `webstudio-update-calls-${process.pid}`) });
  desktop.writeApp(desktop.app, '1.0.0', [process.execPath, repoPath('dist/electron/serve.js'), '--shell']);
  const manifestFile = path.join(desktop.app, 'app.json');
  const manifest: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(manifestFile, JSON.stringify({ ...Object(manifest), updateKey: publicKeyOf(KEY), updateFeed: address }));
  assert.equal(await desktop.launch(), 0, desktop.shownMessage());
  const { server, shell } = desktop.running();
  await waitFor({
    what: 'the new version to be ready',
    read: () => fs.existsSync(path.join(`${desktop.app}.update`, 'ready', 'app.json')),
    until: (ready) => ready,
    // The server waits five seconds before it first looks.
    pollCountMax: 500,
  });
  process.kill(shell.pid, 'SIGUSR2');
  await desktop.everythingEnded(server.pid, shell.pid);
  fs.rmSync(`${desktop.app}.update`, { recursive: true, force: true });
});
