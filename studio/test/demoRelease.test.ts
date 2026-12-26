// Goal: the demo can never reach someone who installs Studio, and installing or running
// Studio stays as it was. The demo lives in `demo/` and leaves only as release assets.
// Method: hold every list that decides what ships, then walk the real tree and any built demo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_ASSETS, DEMO_FILE_BYTES_MAX, DEMO_MANIFEST_ASSET, demoAssetName } from '../scripts/demoAssets';
import { RELEASE_DIRECTORIES, RELEASE_FILES } from '../scripts/releaseFiles';
import { record } from '../src/shared/validation';

const studio = fileURLToPath(new URL('../', import.meta.url));

async function walk(directory: string): Promise<readonly string[]> {
  const queue = [directory];
  const files: string[] = [];
  for (let index = 0; index < queue.length && index < 5_000; index++) {
    const current = queue[index] ?? '';
    for (const entry of await readdir(path.join(studio, current), { withFileTypes: true })) {
      const file = path.posix.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(file);
      } else {
        files.push(file);
      }
    }
  }
  return files;
}

function isDemoPath(file: string): boolean {
  return file.split('/').includes('demo');
}

test('demo release assets can never be taken for an installer', () => {
  const names = [DEMO_MANIFEST_ASSET, ...DEMO_ASSETS.map(demoAssetName)];
  assert.ok(names.length <= 12, 'A release stays far under the 100-asset limit');
  for (const name of names) {
    assert.match(name, /^webstudio-demo-/);
    assert.doesNotMatch(name, /\.(dmg|exe|zip|deb|AppImage|yml|blockmap)$/, 'The site and the updater select installers by suffix');
  }
});

test('no release folder or file is the demo', () => {
  assert.equal(RELEASE_DIRECTORIES.some(isDemoPath), false);
  assert.equal(RELEASE_FILES.some(isDemoPath), false);
});

test('no path a release collects has a demo segment', async () => {
  for (const directory of RELEASE_DIRECTORIES) {
    const files = await walk(directory);
    assert.deepEqual(files.filter(isDemoPath), [], `${directory} holds no demo path`);
  }
});

test('the demo is not in the package', async () => {
  const manifest = record(JSON.parse(await readFile(path.join(studio, 'package.json'), 'utf8')));
  const files = manifest['files'];
  assert.ok(Array.isArray(files));
  assert.equal(
    files.some((file) => String(file).split('/').includes('demo')),
    false,
  );
});

// 1.4.12: a 20.8 MB studio.js passed every check here, then webstudio.invalid refused the manifest (its
// worker accepts files up to 20,000,000 bytes) after the release was public.
test('a demo already built here is within the bound, file by file', async (context) => {
  assert.equal(DEMO_FILE_BYTES_MAX, 20_000_000, "the site's worker/demo.ts FILE_BYTES_MAX");
  const upload = path.join(studio, '.studio/demo-release/upload');
  const names = await readdir(upload).catch(() => undefined);
  if (names === undefined) {
    context.skip('no demo built here');
    return;
  }
  for (const name of DEMO_ASSETS) {
    const size = (await lstat(path.join(upload, demoAssetName(name)))).size;
    assert.ok(size <= DEMO_FILE_BYTES_MAX, `${name} is ${size} bytes, over ${DEMO_FILE_BYTES_MAX}`);
  }
});
