// What a LevelDB folder holds, read and never written: Chromium keeps a page's `localStorage` in one, and that is where
// the Electron app kept a person's preferences (app/electronPreferences.ts). Only the two file kinds that carry entries
// are read, the write-ahead logs and the sorted tables. Every entry has a sequence number, so the newest one for a key
// wins whichever file it is in, and the manifest is not needed.
//
// Checksums are not verified: a torn or damaged file fails a bounds check and is reported, and what the other files
// hold is still read.
import fs from 'node:fs';
import path from 'node:path';

const LOG_BLOCK_BYTES = 32_768;
const LOG_HEADER_BYTES = 7;
const BATCH_HEADER_BYTES = 12;
const FOOTER_BYTES = 48;
const BLOCK_TRAILER_BYTES = 5;
const TABLE_MAGIC = 0xdb4775248b80fb57n;

interface Entry {
  readonly sequence: bigint;
  /** Absent where the key was removed. */
  readonly value: Buffer | undefined;
}

export interface LevelEntries {
  /** The live entries, by their key's bytes as a `latin1` string, which keeps every byte. */
  readonly values: ReadonlyMap<string, Buffer>;
  /** The files that could not be read to their end, and why. */
  readonly problems: readonly string[];
}

/** Reads every live entry of the database in `folder`. A folder that is not there holds nothing. */
export function readLevelDb(folder: string): LevelEntries {
  const newest = new Map<string, Entry>();
  const problems: string[] = [];
  const note = (key: Buffer, entry: Entry): void => {
    const name = key.toString('latin1');
    const held = newest.get(name);
    if (held === undefined || held.sequence < entry.sequence) {
      newest.set(name, entry);
    }
  };
  for (const name of namesIn(folder)) {
    const read = name.endsWith('.log') ? readLog : name.endsWith('.ldb') || name.endsWith('.sst') ? readTable : undefined;
    if (read === undefined) {
      continue;
    }
    try {
      read(fs.readFileSync(path.join(folder, name)), note);
    } catch (error: unknown) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const values = new Map<string, Buffer>();
  for (const [key, entry] of newest) {
    if (entry.value !== undefined) {
      values.set(key, entry.value);
    }
  }
  return { values, problems };
}

function namesIn(folder: string): readonly string[] {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
}

type Note = (key: Buffer, entry: Entry) => void;

/** A cursor over bytes. Reading past the end is damage, and throws. */
function reader(bytes: Buffer): {
  readonly done: () => boolean;
  readonly byte: () => number;
  readonly take: (length: number) => Buffer;
  readonly varint: () => number;
} {
  let at = 0;
  const take = (length: number): Buffer => {
    if (length < 0 || at + length > bytes.length) {
      throw new Error('The data ends early');
    }
    at += length;
    return bytes.subarray(at - length, at);
  };
  const byte = (): number => take(1).readUInt8(0);
  return {
    done: () => at >= bytes.length,
    byte,
    take,
    varint: () => {
      let value = 0;
      // Ends: each turn takes one byte, and there are only so many.
      for (let index = 0; index < bytes.length; index += 1) {
        const next = byte();
        value += (next % 128) * 128 ** index;
        if (next < 128) {
          return value;
        }
      }
      throw new Error('The data ends early');
    },
  };
}

/** A log is 32 KiB blocks of records; a write too long for one block is split into first, middle and last pieces. */
function readLog(bytes: Buffer, note: Note): void {
  const pieces: Buffer[] = [];
  let at = 0;
  while (at + LOG_HEADER_BYTES <= bytes.length) {
    const blockLeft = LOG_BLOCK_BYTES - (at % LOG_BLOCK_BYTES);
    if (blockLeft < LOG_HEADER_BYTES) {
      at += blockLeft;
      continue;
    }
    const length = bytes.readUInt16LE(at + 4);
    const type = bytes.readUInt8(at + 6);
    const end = at + LOG_HEADER_BYTES + length;
    if (end > bytes.length) {
      return; // The last write was cut off: the program ended in the middle of it.
    }
    const data = bytes.subarray(at + LOG_HEADER_BYTES, end);
    at = end;
    // 1 is a whole record, 2 a first piece, 3 a middle one, 4 the last; 0 is space set aside and not used.
    if (type === 1 || type === 2) {
      pieces.length = 0;
    }
    if (type >= 1 && type <= 4) {
      pieces.push(data);
    }
    if (type === 1 || type === 4) {
      readBatch(Buffer.concat(pieces), note);
      pieces.length = 0;
    }
  }
}

function readBatch(batch: Buffer, note: Note): void {
  const source = reader(batch);
  const header = source.take(BATCH_HEADER_BYTES);
  const first = header.readBigUInt64LE(0);
  const count = header.readUInt32LE(8);
  for (let index = 0; index < count; index += 1) {
    const type = source.byte();
    const key = source.take(source.varint());
    const value = type === 1 ? source.take(source.varint()) : undefined;
    note(key, { sequence: first + BigInt(index), value });
  }
}

/** A table ends in a footer that points to its index block, which points to its data blocks. */
function readTable(bytes: Buffer, note: Note): void {
  if (bytes.length < FOOTER_BYTES || bytes.readBigUInt64LE(bytes.length - 8) !== TABLE_MAGIC) {
    throw new Error('Not a table');
  }
  const footer = reader(bytes.subarray(bytes.length - FOOTER_BYTES));
  footer.varint(); // The metaindex block's place and size: nothing here is read from it.
  footer.varint();
  const index = readBlock(bytes, footer.varint(), footer.varint());
  for (const [, handle] of blockEntries(index)) {
    const place = reader(handle);
    for (const [internalKey, value] of blockEntries(readBlock(bytes, place.varint(), place.varint()))) {
      // The last eight bytes are the sequence number above a byte that says value or removal.
      const tag = internalKey.readBigUInt64LE(internalKey.length - 8);
      note(internalKey.subarray(0, internalKey.length - 8), { sequence: tag >> 8n, value: (tag & 0xffn) === 1n ? value : undefined });
    }
  }
}

function readBlock(table: Buffer, offset: number, size: number): Buffer {
  if (offset + size + BLOCK_TRAILER_BYTES > table.length) {
    throw new Error('A block lies outside the table');
  }
  const contents = table.subarray(offset, offset + size);
  const compression = table.readUInt8(offset + size);
  if (compression === 0) {
    return contents;
  }
  if (compression === 1) {
    return unsnappy(contents);
  }
  throw new Error(`A block is compressed in a way that is not read (${String(compression)})`);
}

/** A block's entries, each key sharing a beginning with the one before; a list of restart points follows them. */
function* blockEntries(block: Buffer): Generator<readonly [Buffer, Buffer]> {
  const restarts = block.readUInt32LE(block.length - 4);
  const source = reader(block.subarray(0, block.length - 4 * (restarts + 1)));
  let key: Buffer = Buffer.alloc(0);
  while (!source.done()) {
    const shared = source.varint();
    const rest = source.varint();
    const valueLength = source.varint();
    key = Buffer.concat([key.subarray(0, shared), source.take(rest)]);
    yield [key, source.take(valueLength)];
  }
}

/** Snappy's block format: the length, then runs of new bytes and copies of earlier ones. */
function unsnappy(compressed: Buffer): Buffer {
  const source = reader(compressed);
  const output = Buffer.alloc(source.varint());
  let written = 0;
  const little = (length: number): number => source.take(length).readUIntLE(0, length);
  while (!source.done()) {
    const tag = source.byte();
    const kind = tag % 4;
    const high = Math.floor(tag / 4);
    if (kind === 0) {
      const length = (high < 60 ? high : little(high - 59)) + 1;
      if (written + length > output.length) {
        throw new Error('A block is longer than it says');
      }
      source.take(length).copy(output, written);
      written += length;
      continue;
    }
    const length = kind === 1 ? (high % 8) + 4 : high + 1;
    const distance = kind === 1 ? Math.floor(high / 8) * 256 + source.byte() : little(kind === 2 ? 2 : 4);
    if (distance === 0 || distance > written || written + length > output.length) {
      throw new Error('A block copies from outside itself');
    }
    // One byte at a time: a copy may read what it is itself writing, which is how a run repeats.
    for (let index = 0; index < length; index += 1) {
      output[written] = output[written - distance] ?? 0;
      written += 1;
    }
  }
  if (written !== output.length) {
    throw new Error('A block is shorter than it says');
  }
  return output;
}
