// Goal: the pictures the app shrinks (a sent image's thumbnail, an app's snapshot) come out at the size and in the
// format asked for, what is not a picture is a value, and a server that reads no picture never loads the codecs.
// Method: pictures made by `sharp` in the test, read back by it after going through `readImage`. The loop that
// attachmentThumbnail.ts runs over `nativeImage` is run over it here. Loading is watched in a process of its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import sharp, { type Color } from 'sharp';
import { test } from 'vite-plus/test';
import { readImage, type HostImage } from '#dist/electron/host/node/imageOps.js';
import { repoPath } from '../../../helpers/sources.ts';

const picture = (width: number, height: number, background: Color = '#cc3300') => sharp({ create: { width, height, channels: 4, background } });

async function read(bytes: Uint8Array): Promise<HostImage> {
  const image = await readImage(bytes);
  assert.equal(image.ok, true, JSON.stringify(image));
  if (!image.ok) {
    throw new Error('unreachable');
  }
  return image.value;
}

const pixel = async (bytes: Buffer): Promise<readonly number[]> => [...(await sharp(bytes).raw().toBuffer()).subarray(0, 3)];

test('a picture is shrunk to a width with its proportions kept, and encoded as asked', async () => {
  const image = await read(await picture(1_000, 333).png().toBuffer());
  assert.deepEqual(image.getSize(), { width: 1_000, height: 333 });
  const small = image.resize({ width: 320 });
  assert.deepEqual(small.getSize(), { width: 320, height: 107 });
  const png = await sharp(await small.toPNG()).metadata();
  assert.deepEqual([png.format, png.width, png.height], ['png', 320, 107]);
  const jpeg = await sharp(await small.toJPEG(70)).metadata();
  assert.deepEqual([jpeg.format, jpeg.width, jpeg.height], ['jpeg', 320, 107]);
  // Again from what was already made smaller, as the snapshot's halving does; the first is unchanged.
  assert.deepEqual((await sharp(await small.resize({ width: 1 }).toPNG()).metadata()).height, 1);
  assert.deepEqual(image.getSize(), { width: 1_000, height: 333 });
  assert.equal((await sharp(await image.toPNG()).metadata()).width, 1_000);
});

test('lower quality is a smaller file, so the thumbnail’s loop comes within its bound', async () => {
  const noise = Buffer.from(Array.from({ length: 320 * 200 * 3 }, (_, index) => (index * 7_919) % 251));
  const image = await read(
    await sharp(noise, { raw: { width: 320, height: 200, channels: 3 } })
      .png()
      .toBuffer(),
  );
  const [good, fair, poor] = await Promise.all([70, 50, 30].map(async (quality) => (await image.toJPEG(quality)).length));
  assert.equal(Number(good) > Number(fair) && Number(fair) > Number(poor), true, [good, fair, poor].join(' > '));
});

test('a photo is turned the way its camera says, and see-through becomes white in a JPEG', async () => {
  const sideways = await picture(400, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const image = await read(sideways);
  assert.deepEqual(image.getSize(), { width: 200, height: 400 });
  const turned = await sharp(await image.resize({ width: 100 }).toPNG()).metadata();
  assert.deepEqual([turned.width, turned.height], [100, 200]);
  const clear = await read(await picture(8, 8, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer());
  assert.deepEqual(await pixel(await clear.toJPEG(90)), [255, 255, 255]);
});

test('each format a person attaches is read, and what is not a picture is a value', async () => {
  for (const format of ['png', 'jpeg', 'webp', 'gif', 'avif'] as const) {
    assert.deepEqual((await read(await picture(64, 32).toFormat(format).toBuffer())).getSize(), { width: 64, height: 32 }, format);
  }
  const cut = (await picture(64, 32).png().toBuffer()).subarray(0, 20);
  for (const bytes of [Buffer.alloc(0), Buffer.from('not a picture'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'), cut]) {
    assert.deepEqual(await readImage(bytes), { ok: false, error: { kind: 'not-an-image' } });
  }
});

test('the codecs are loaded by the first picture, not with the module', () => {
  const script = `
    const { readImage } = require(${JSON.stringify(repoPath('dist/electron/host/node/imageOps.js'))});
    const loaded = () => Object.keys(require.cache).some((file) => /[\\\\/]sharp[\\\\/]/.test(file));
    const before = loaded();
    readImage(Buffer.from('x')).then(() => console.log(before, loaded()));`;
  assert.equal(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim(), 'false true');
});
