// Goal: an item moved to the bin can be put back by the system's own file manager, nothing already in the bin is
// replaced, a link's target is never touched, and a failure is a value that leaves the item where it was.
// Method: on Linux the real implementation runs against a home folder of the test's own, and what it wrote is read back
// as the freedesktop.org specification describes it; `/dev/shm` stands for a second volume. macOS and Windows are held
// to the commands they would run, through a stand-in for the runner, since only those systems can run them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import type { CommandRequest, RunCommand } from '#dist/electron/host/node/command.js';
import { createTrash, type TrashHost } from '#dist/electron/host/node/trash.js';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';

const NOW = new Date(2026, 11, 24, 9, 5, 7);
const SECOND_VOLUME = '/dev/shm';
const onLinux = process.platform === 'linux';
const hasSecondVolume = onLinux && fs.existsSync(SECOND_VOLUME) && fs.statSync(SECOND_VOLUME).dev !== fs.statSync(longTemporaryFolderRoot()).dev;

function longTemporaryFolderRoot(): string {
  const folder = longTemporaryFolder('webstudio-trash-probe-');
  fs.rmdirSync(folder);
  return path.dirname(folder);
}

const noCommand: RunCommand = () => Promise.reject(new Error('No command runs on Linux'));

interface World {
  readonly home: string;
  readonly work: string;
  readonly files: string;
  readonly info: string;
  readonly trash: ReturnType<typeof createTrash>;
}

function world(context: TestContext, options: { readonly workIn?: string; readonly homeIn?: string } = {}): World {
  const folder = (parent: string | undefined, prefix: string): string => {
    const made = parent === undefined ? longTemporaryFolder(prefix) : fs.mkdtempSync(path.join(parent, prefix));
    context.onTestFinished(() => fs.rmSync(made, { recursive: true, force: true }));
    return made;
  };
  const home = folder(options.homeIn, 'webstudio-trash-home-');
  const work = folder(options.workIn, 'webstudio-trash-work-');
  const bin = path.join(home, '.local/share/Trash');
  const host: TrashHost = { platform: 'linux', environment: {}, homeDirectory: home, userId: process.getuid?.(), now: () => NOW, run: noCommand };
  return { home, work, files: path.join(bin, 'files'), info: path.join(bin, 'info'), trash: createTrash(host) };
}

const infoOf = (info: string, name: string): string => fs.readFileSync(path.join(info, `${name}.trashinfo`), 'utf8');

test.runIf(onLinux)('a file goes to the home bin with where it came from and when', async (context) => {
  const { work, files, info, trash } = world(context);
  const item = path.join(work, 'über uns 100%.astro');
  fs.writeFileSync(item, 'page');
  assert.deepEqual(await trash.move(item), { ok: true, value: undefined });
  assert.equal(fs.existsSync(item), false);
  assert.equal(fs.readFileSync(path.join(files, 'über uns 100%.astro'), 'utf8'), 'page');
  const from = work.split('/').map(encodeURIComponent).join('/');
  assert.equal(infoOf(info, 'über uns 100%.astro'), `[Trash Info]\nPath=${from}/%C3%BCber%20uns%20100%25.astro\nDeletionDate=2026-12-24T09:05:07\n`);
  assert.equal(fs.statSync(path.dirname(files)).mode & 0o777, 0o700);
});

test.runIf(onLinux)('items of one name are all kept, and one left in the bin without its info is not replaced', async (context) => {
  const { work, files, info, trash } = world(context);
  const item = path.join(work, 'a.txt');
  for (const contents of ['one', 'two']) {
    fs.writeFileSync(item, contents);
    assert.equal((await trash.move(item)).ok, true);
  }
  // Another program's leftover: no info file names it.
  fs.writeFileSync(path.join(files, 'a.3.txt'), 'leftover');
  fs.writeFileSync(item, 'three');
  assert.equal((await trash.move(item)).ok, true);
  const contents = Object.fromEntries(fs.readdirSync(files).map((name) => [name, fs.readFileSync(path.join(files, name), 'utf8')]));
  assert.deepEqual(contents, { 'a.txt': 'one', 'a.2.txt': 'two', 'a.3.txt': 'leftover', 'a.4.txt': 'three' });
  assert.deepEqual(fs.readdirSync(info).sort(), ['a.2.txt.trashinfo', 'a.4.txt.trashinfo', 'a.txt.trashinfo']);
});

test.runIf(onLinux)('items binned at the same moment each get a name of their own', async (context) => {
  const { work, files, info, trash } = world(context);
  const items = Array.from({ length: 150 }, (_, index) => path.join(work, String(index), 'page.astro'));
  for (const item of items) {
    fs.mkdirSync(path.dirname(item));
    fs.writeFileSync(item, item);
  }
  const moved = await Promise.all(items.map((item) => trash.move(item)));
  assert.equal(
    moved.every((result) => result.ok),
    true,
  );
  assert.deepEqual(
    fs
      .readdirSync(files)
      .map((name) => fs.readFileSync(path.join(files, name), 'utf8'))
      .sort(),
    [...items].sort(),
  );
  assert.equal(fs.readdirSync(info).length, items.length);
});

test.runIf(onLinux)('a folder goes whole, and a link goes without what it points at', async (context) => {
  const { work, files, trash } = world(context);
  fs.mkdirSync(path.join(work, 'site/src'), { recursive: true });
  fs.writeFileSync(path.join(work, 'site/src/index.astro'), 'home');
  fs.symlinkSync(path.join(work, 'site'), path.join(work, 'link'));
  // A trailing slash would name the folder behind the link.
  assert.equal((await trash.move(path.join(work, 'link') + '/')).ok, true);
  assert.equal(fs.lstatSync(path.join(files, 'link')).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(work, 'site/src/index.astro')), true);
  assert.equal((await trash.move(path.join(work, 'site'))).ok, true);
  assert.equal(fs.readFileSync(path.join(files, 'site/src/index.astro'), 'utf8'), 'home');
});

test.runIf(onLinux)('a name as long as the file system allows still fits beside its info file', async (context) => {
  const { work, files, info, trash } = world(context);
  const name = `${'é'.repeat(125)}.html`;
  fs.writeFileSync(path.join(work, name), 'long');
  assert.equal((await trash.move(path.join(work, name))).ok, true);
  const [kept = ''] = fs.readdirSync(files);
  assert.equal(kept.endsWith('.html'), true);
  assert.equal(kept.includes('\uFFFD'), false);
  // Restoring gives the whole name back.
  assert.equal(infoOf(info, kept).includes(`/${encodeURIComponent(name)}\n`), true);
});

test.runIf(onLinux)('what cannot be moved stays, leaves nothing in the bin, and says why', async (context) => {
  const { home, work, files, info, trash } = world(context);
  const missing = await trash.move(path.join(work, 'missing'));
  assert.equal(missing.ok ? undefined : missing.error.kind, 'missing');
  await assert.rejects(trash.trashItem(path.join(work, 'missing')), { code: 'ENOENT' });
  const own = await trash.move(home);
  assert.equal(own.ok ? undefined : own.error.code, 'EINVAL');
  if (process.getuid?.() === 0) {
    return; // Root may write anywhere, so nothing below is refused.
  }
  const locked = path.join(work, 'locked');
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, 'a.txt'), 'kept');
  fs.chmodSync(locked, 0o555);
  const refused = await trash.move(path.join(locked, 'a.txt'));
  fs.chmodSync(locked, 0o755);
  assert.equal(refused.ok ? undefined : refused.error.kind, 'refused');
  assert.equal(refused.ok ? undefined : refused.error.code, 'EACCES');
  assert.equal(fs.readFileSync(path.join(locked, 'a.txt'), 'utf8'), 'kept');
  assert.deepEqual([...fs.readdirSync(files), ...fs.readdirSync(info)], []);
});

test.runIf(hasSecondVolume)('an item on another volume goes to that volume’s own bin, named from its top', async (context) => {
  const { home, work, trash } = world(context, { workIn: SECOND_VOLUME });
  const bin = path.join(SECOND_VOLUME, `.Trash-${process.getuid?.()}`);
  const existed = fs.existsSync(bin);
  const name = `${path.basename(work)}.txt`;
  context.onTestFinished(() => {
    fs.rmSync(path.join(bin, 'files', name), { force: true });
    fs.rmSync(path.join(bin, 'info', `${name}.trashinfo`), { force: true });
    if (!existed) {
      // Only empty folders: anything another program binned meanwhile stays.
      for (const folder of ['files', 'info', '']) {
        fs.rmdirSync(path.join(bin, folder));
      }
    }
  });
  fs.writeFileSync(path.join(work, name), 'elsewhere');
  assert.deepEqual(await trash.move(path.join(work, name)), { ok: true, value: undefined });
  assert.equal(fs.readFileSync(path.join(bin, 'files', name), 'utf8'), 'elsewhere');
  assert.match(infoOf(path.join(bin, 'info'), name), new RegExp(`^Path=${path.basename(work)}/${name}$`, 'm'));
  assert.deepEqual(fs.readdirSync(path.join(home, '.local/share/Trash/files')), []);
});

test.runIf(hasSecondVolume && process.getuid?.() !== 0)('a volume that takes no bin has its items copied to the home bin', async (context) => {
  // The item's volume is the system's, whose top only root writes; the home folder is on the second one.
  const { work, files, trash } = world(context, { homeIn: SECOND_VOLUME });
  fs.mkdirSync(path.join(work, 'site/locked'), { recursive: true });
  fs.writeFileSync(path.join(work, 'site/page.astro'), 'page');
  fs.symlinkSync('page.astro', path.join(work, 'site/link'));
  fs.utimesSync(path.join(work, 'site/page.astro'), 1_000, 2_000);
  assert.deepEqual(await trash.move(path.join(work, 'site')), { ok: true, value: undefined });
  assert.equal(fs.existsSync(path.join(work, 'site')), false);
  assert.equal(fs.readFileSync(path.join(files, 'site/page.astro'), 'utf8'), 'page');
  assert.equal(fs.statSync(path.join(files, 'site/page.astro')).mtimeMs, 2_000_000);
  assert.equal(fs.readlinkSync(path.join(files, 'site/link')), 'page.astro');
});

test.runIf(hasSecondVolume && process.getuid?.() !== 0)('a copy that cannot finish is taken back, and the original is whole', async (context) => {
  const { work, files, info, trash } = world(context, { homeIn: SECOND_VOLUME });
  fs.mkdirSync(path.join(work, 'site'));
  fs.writeFileSync(path.join(work, 'site/a.txt'), 'a');
  fs.writeFileSync(path.join(work, 'site/b.txt'), 'b');
  fs.chmodSync(path.join(work, 'site/b.txt'), 0o000);
  const refused = await trash.move(path.join(work, 'site'));
  assert.equal(refused.ok ? undefined : refused.error.code, 'EACCES');
  assert.deepEqual(fs.readdirSync(path.join(work, 'site')), ['a.txt', 'b.txt']);
  assert.deepEqual([...fs.readdirSync(files), ...fs.readdirSync(info)], []);
});

// ───────────────────────────── The systems this suite cannot run on ─────────────────────────────

/** A system that answers each command as told; `takes` commands move the item away. */
function commandHost(context: TestContext, platform: NodeJS.Platform, answers: readonly ('takes' | 'refuses' | 'no-bin')[]) {
  const home = longTemporaryFolder('webstudio-trash-commands-');
  context.onTestFinished(() => fs.rmSync(home, { recursive: true, force: true }));
  const item = path.join(home, `it's "here" $(rm).txt`);
  fs.writeFileSync(item, 'x');
  const asked: CommandRequest[] = [];
  const run: RunCommand = (request) => {
    const answer = answers[asked.length] ?? 'refuses';
    asked.push(request);
    if (answer === 'takes') {
      fs.rmSync(item);
    }
    const exitCode = { takes: 0, refuses: 1, 'no-bin': 3 }[answer];
    return Promise.resolve({ ok: true, value: { exitCode, stdout: '', stderr: answer === 'takes' ? '' : 'Said no.\n' } });
  };
  const trash = createTrash({ platform, environment: {}, homeDirectory: home, userId: undefined, now: () => NOW, run });
  return { item, asked, trash, home };
}

test('on macOS Finder is asked, with the path as an argument and not in the script', async (context) => {
  const { item, asked, trash } = commandHost(context, 'darwin', ['takes']);
  assert.equal((await trash.move(item)).ok, true);
  assert.equal(asked.length, 1);
  const [request] = asked;
  assert.equal(request?.command, '/usr/bin/osascript');
  assert.equal(request?.args.at(-1), item);
  assert.equal(
    request?.args.slice(0, -1).some((argument) => argument.includes('rm')),
    false,
  );
  assert.equal(request?.args.includes('tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)'), true);
});

test('on macOS a refusing Finder is followed by the system’s own call, and a link never reaches Finder', async (context) => {
  const refusing = commandHost(context, 'darwin', ['refuses', 'takes']);
  assert.equal((await refusing.trash.move(refusing.item)).ok, true);
  assert.equal(refusing.asked[1]?.args.join(' ').includes('trashItemAtURL'), true);
  const linked = commandHost(context, 'darwin', ['refuses']);
  const link = path.join(linked.home, 'link');
  fs.symlinkSync(linked.item, link);
  assert.deepEqual(await linked.trash.move(link), { ok: false, error: { kind: 'refused', code: undefined, detail: 'Said no.' } });
  assert.equal(linked.asked.length, 1);
  assert.equal(linked.asked[0]?.args.join(' ').includes('trashItemAtURL'), true);
});

test('on Windows the path travels in the environment, and a drive without a bin is said, not deleted from', async (context) => {
  const taking = commandHost(context, 'win32', ['takes']);
  assert.equal((await taking.trash.move(taking.item)).ok, true);
  const [request] = taking.asked;
  assert.equal(request?.environment?.['WEBSTUDIO_TRASH_ITEM'], taking.item);
  assert.match(request?.command ?? '', /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.equal(request?.args.join(' ').includes('rm'), false);
  assert.equal(request?.args.join(' ').includes('SendToRecycleBin'), true);
  const without = commandHost(context, 'win32', ['no-bin']);
  assert.deepEqual(await without.trash.move(without.item), { ok: false, error: { kind: 'no-bin', code: undefined, detail: 'Said no.' } });
  assert.equal(fs.existsSync(without.item), true);
});
