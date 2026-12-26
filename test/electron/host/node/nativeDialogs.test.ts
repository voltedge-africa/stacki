// Goal: the folder browser shows any folder, of any size, in a steady order and with nothing lost or shown twice from
// page to page, and an entry that cannot be read takes nothing else with it.
// Method: real folders listed through `listFolderPage`; one is large and changed between pages. What Windows and macOS
// would answer comes from a stand-in for the command runner and from written-out samples, since the suite runs on one
// system at a time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import type { CommandRequest } from '#dist/electron/host/node/command.js';
import { listFolderPage, pickerPlaces, type PickerEntry, type PickerPage, type PickerRequest } from '#dist/electron/host/node/nativeDialogs.js';
import { linuxVolumes, macVolumes } from '#dist/electron/host/node/volumes.js';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';

const posix = process.platform !== 'win32';

function folder(context: TestContext, files: readonly string[] = [], folders: readonly string[] = []): string {
  const made = longTemporaryFolder('webstudio-picker-');
  context.onTestFinished(() => fs.rmSync(made, { recursive: true, force: true }));
  folders.forEach((name) => fs.mkdirSync(path.join(made, name)));
  files.forEach((name) => fs.writeFileSync(path.join(made, name), name));
  return made;
}

async function page(request: PickerRequest): Promise<PickerPage> {
  const listed = await listFolderPage(request);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  if (!listed.ok) {
    throw new Error('unreachable');
  }
  return listed.value;
}

const names = (entries: readonly PickerEntry[]): readonly string[] => entries.map((entry) => entry.name);

test('folders come first, names are ordered as people read them, and each entry says what it is', async (context) => {
  const root = folder(context, ['page 10.astro', 'page 2.astro', 'Écran.png', 'alpha.txt', '.env'], ['src', 'Public', '.git']);
  const shown = await page({ folder: root });
  assert.deepEqual(names(shown.entries), ['Public', 'src', 'alpha.txt', 'Écran.png', 'page 2.astro', 'page 10.astro']);
  assert.equal(shown.entryCount, 6);
  assert.equal(shown.cursor, undefined);
  assert.equal(shown.parent, path.dirname(root));
  const alpha = shown.entries.find((entry) => entry.name === 'alpha.txt');
  const { mtimeMs } = fs.statSync(path.join(root, 'alpha.txt'));
  assert.deepEqual(alpha, {
    name: 'alpha.txt',
    path: path.join(root, 'alpha.txt'),
    kind: 'file',
    link: 'direct',
    visibility: 'shown',
    details: { sizeBytes: 9, modifiedMs: mtimeMs },
  });
  const everything = await page({ folder: root, hidden: 'included' });
  assert.deepEqual(names(everything.entries.filter((entry) => entry.visibility === 'hidden')), ['.git', '.env']);
  assert.deepEqual(names((await page({ folder: root, show: 'folders' })).entries), ['Public', 'src']);
});

test.runIf(posix)('a link shows what it leads to, one that leads nowhere is still listed, and a loop is not followed', async (context) => {
  const root = folder(context, ['file.txt'], ['site']);
  fs.symlinkSync('site', path.join(root, 'to-folder'));
  fs.symlinkSync('file.txt', path.join(root, 'to-file'));
  fs.symlinkSync('gone', path.join(root, 'to-nothing'));
  fs.symlinkSync('loop', path.join(root, 'loop'));
  const { entries } = await page({ folder: root });
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.kind, entry.link, entry.details !== undefined]),
    [
      ['site', 'folder', 'direct', true],
      ['to-folder', 'folder', 'link', true],
      ['file.txt', 'file', 'direct', true],
      ['loop', 'missing', 'link', true],
      ['to-file', 'file', 'link', true],
      ['to-nothing', 'missing', 'link', true],
    ],
  );
  assert.deepEqual(names((await page({ folder: root, show: 'folders' })).entries), ['site', 'to-folder']);
  // Going into a linked folder keeps the link's own path, so going up comes back here.
  assert.equal((await page({ folder: path.join(root, 'to-folder') })).parent, root);
});

test('every entry of a large folder is on exactly one page, also when the folder changes meanwhile', async (context) => {
  const files = Array.from({ length: 5_000 }, (_, index) => `image-${index}.png`);
  const root = folder(context, files);
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const next: PickerPage = await page({ folder: root, pageSize: 700, ...(cursor === undefined ? {} : { cursor }) });
    assert.equal(next.entryCount, 5_000);
    seen.push(...names(next.entries));
    cursor = next.cursor;
    pages += 1;
  } while (cursor !== undefined);
  assert.equal(pages, 8);
  assert.deepEqual(seen, files); // Numbered in the order the browser sorts them.

  const first = await page({ folder: root, pageSize: 10 });
  assert.equal(first.cursor === undefined, false);
  // Another listing takes the kept one's place, so the next page reads the folder again: without its tenth file.
  await page({ folder: path.dirname(root), pageSize: 1 });
  fs.rmSync(path.join(root, 'image-9.png'));
  fs.writeFileSync(path.join(root, 'image-0-new.png'), '');
  const second = await page({ folder: root, pageSize: 3, ...(first.cursor === undefined ? {} : { cursor: first.cursor }) });
  assert.deepEqual(names(second.entries), ['image-10.png', 'image-11.png', 'image-12.png']);
});

test('a folder that cannot be listed says why', async (context) => {
  const root = folder(context, ['file.txt'], ['locked']);
  const failure = async (request: PickerRequest): Promise<string | undefined> => {
    const listed = await listFolderPage(request);
    return listed.ok ? undefined : listed.error;
  };
  assert.equal(await failure({ folder: 'relative' }), 'not-absolute');
  assert.equal(await failure({ folder: path.join(root, 'missing') }), 'missing');
  assert.equal(await failure({ folder: path.join(root, 'file.txt') }), 'not-a-folder');
  assert.equal(await failure({ folder: root, cursor: 'nonsense' }), 'bad-cursor');
  if (posix && process.getuid?.() !== 0) {
    fs.chmodSync(path.join(root, 'locked'), 0o000);
    context.onTestFinished(() => fs.chmodSync(path.join(root, 'locked'), 0o700));
    assert.equal(await failure({ folder: path.join(root, 'locked') }), 'not-allowed');
    // It is still an entry of the folder above.
    assert.deepEqual(names((await page({ folder: root })).entries), ['locked', 'file.txt']);
  }
});

test.runIf(posix && process.getuid?.() !== 0)('entries the person may list but not look at are shown without details', async (context) => {
  const root = folder(context, [], ['half']);
  const half = path.join(root, 'half');
  fs.writeFileSync(path.join(half, 'secret.txt'), 'x');
  fs.chmodSync(half, 0o444);
  context.onTestFinished(() => fs.chmodSync(half, 0o700));
  const { entries } = await page({ folder: half });
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.details]),
    [['secret.txt', undefined]],
  );
});

// ───────────────────────────── Places ─────────────────────────────

test('the places start with the home folder and include this computer’s own top', async () => {
  const places = await pickerPlaces();
  assert.equal(places[0]?.kind, 'home');
  assert.equal(
    places.some((place) => place.kind === (posix ? 'root' : 'drive')),
    true,
  );
});

test('on Linux the volumes are the disks and shares people use, not the system’s own mounts', () => {
  const mountinfo = [
    '23 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw',
    '24 23 0:5 / /proc rw - proc proc rw',
    '25 23 259:1 / /boot/efi rw - vfat /dev/nvme0n1p1 rw',
    '26 23 7:1 / /snap/core/1 ro shared:9 - squashfs /dev/loop1 ro',
    '27 23 0:30 / /run/user/1000 rw - tmpfs tmpfs rw',
    '28 23 8:1 / /run/media/ada/My\\040Stick rw shared:7 master:2 - exfat /dev/sda1 rw',
    '29 23 0:50 / /home/ada/work rw - fuse.sshfs ada@host:/work rw',
    '30 23 259:3 / /home rw - ext4 /dev/nvme0n1p3 rw',
    '31 23 0:60 / /mnt/c rw - 9p C:\\134 rw',
    '32 23 0:61 / /var/lib/docker/overlay2/x/merged rw - overlay overlay rw',
    '33 23 0:62 / /mnt/auto rw - autofs systemd-1 rw',
    '',
  ].join('\n');
  assert.deepEqual(linuxVolumes(mountinfo), [
    { kind: 'volume', path: '/run/media/ada/My Stick', label: 'My Stick' },
    { kind: 'volume', path: '/home/ada/work', label: 'work' },
    { kind: 'volume', path: '/home', label: 'home' },
    { kind: 'volume', path: '/mnt/c', label: 'c' },
  ]);
});

test.runIf(posix)('on macOS the start-up disk, which is a link to the top, is not listed twice', async (context) => {
  const volumes = folder(context, [], ['Backup', '.timemachine']);
  fs.symlinkSync('/', path.join(volumes, 'Macintosh HD'));
  assert.deepEqual(await macVolumes(volumes), [{ kind: 'volume', path: path.join(volumes, 'Backup'), label: 'Backup' }]);
  assert.deepEqual(await macVolumes(path.join(volumes, 'missing')), []);
});

test('on Windows the drives come from the system, and the system’s own is there without it', async () => {
  const host = (stdout: string | undefined) => ({
    platform: 'win32' as const,
    environment: { SystemDrive: 'D:' },
    homeDirectory: 'D:\\Users\\ada',
    run: () =>
      Promise.resolve(
        stdout === undefined ? ({ ok: false, error: { kind: 'timeout' } } as const) : ({ ok: true, value: { exitCode: 0, stdout, stderr: '' } } as const),
      ),
  });
  assert.deepEqual(await pickerPlaces(host('C:\\|Windows\r\nE:\\|\r\nZ:\\|a|b\r\n')), [
    { kind: 'home', path: 'D:\\Users\\ada', label: undefined },
    { kind: 'drive', path: 'C:\\', label: 'Windows' },
    { kind: 'drive', path: 'E:\\', label: undefined },
    { kind: 'drive', path: 'Z:\\', label: 'a|b' },
  ]);
  assert.deepEqual((await pickerPlaces(host(undefined))).at(-1), { kind: 'drive', path: 'D:\\', label: undefined });
});

test('on Windows a file with the hidden attribute is hidden, and the folder is not part of the command', async (context) => {
  const root = folder(context, ['desktop.ini', 'page.astro']);
  const asked: CommandRequest[] = [];
  const listed = await listFolderPage(
    { folder: root },
    {
      platform: 'win32',
      environment: {},
      homeDirectory: root,
      run: (request) => {
        asked.push(request);
        return Promise.resolve({ ok: true, value: { exitCode: 0, stdout: 'desktop.ini\r\n', stderr: '' } });
      },
    },
  );
  assert.deepEqual(listed.ok ? names(listed.value.entries) : [], ['page.astro']);
  assert.equal(asked[0]?.workingDirectory, root);
  assert.equal(asked[0]?.args.join(' ').includes(root), false);
});
