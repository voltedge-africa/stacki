// Reads one file out of a zip archive. Node has the decompression and not the container, and a dependency for the one
// archive this repository opens would cost more than these lines. The archive's checksum is pinned
// (`desktop/neutralino.lock.json`), so what is read here is always the same known bytes.

import { inflateRawSync } from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const END_OF_DIRECTORY_BYTES = 22;

export function readZipEntry(archive: Buffer, name: string): Buffer {
  // The end record has no comment in these archives, but searching backwards costs nothing and allows one.
  let end = archive.length - END_OF_DIRECTORY_BYTES;
  while (end >= 0 && archive.readUInt32LE(end) !== END_OF_DIRECTORY) {
    end -= 1;
  }
  if (end < 0) {
    throw new Error('not a zip archive');
  }
  const entryCount = archive.readUInt16LE(end + 10);
  let position = archive.readUInt32LE(end + 16);
  for (let index = 0; index < entryCount && archive.readUInt32LE(position) === DIRECTORY_ENTRY; index += 1) {
    const nameBytes = archive.readUInt16LE(position + 28);
    if (archive.toString('utf8', position + 46, position + 46 + nameBytes) === name) {
      const packedBytes = archive.readUInt32LE(position + 20);
      const local = archive.readUInt32LE(position + 42);
      const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
      const packed = archive.subarray(start, start + packedBytes);
      return archive.readUInt16LE(position + 10) === 0 ? packed : inflateRawSync(packed);
    }
    position += 46 + nameBytes + archive.readUInt16LE(position + 30) + archive.readUInt16LE(position + 32);
  }
  throw new Error(`the archive has no ${name}`);
}
