// Everything a shell printed, in the order it came, with only the newest of it in memory (openspec client-weight 5.2).
// The server stays the size it is however much a command prints: a block that leaves the window is appended to a file
// in the server's data folder, and read back from there. Nothing is ever dropped (AGENTS.md rule 11): a block that
// cannot be written stays in memory.
//
// The file holds the characters as UTF-16, two bytes each, so a number of the output (shared/ipc/terminalView.ts) says
// where it stands in the file, and half of a surrogate pair at a block's edge is kept as it came.
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { assert } from '../../shared/core/assert';

/** The size of one block: how the output is cut, not how much of it is kept. */
export const OUTPUT_BLOCK_CHARS = 64 * 1024;
/** How much of the newest output stays in memory. */
export const OUTPUT_MEMORY_CHARS = 32 * OUTPUT_BLOCK_CHARS;
const BYTES_PER_CHAR = 2;

export class OutputLog {
  /** The blocks in memory; every one but the last is full. */
  private readonly blocks: string[] = [];
  /** How many blocks, from the start, are in the file and no longer here. */
  private spilled = 0;
  private stored = 0;
  private handle: number | undefined;

  public constructor(private readonly file: string) {}

  public get length(): number {
    return this.stored;
  }

  public append(data: string): void {
    let taken = 0;
    while (taken < data.length) {
      const room = OUTPUT_BLOCK_CHARS - (this.stored % OUTPUT_BLOCK_CHARS);
      const part = data.slice(taken, taken + room);
      if (room === OUTPUT_BLOCK_CHARS) {
        this.spill();
        this.blocks.push(part);
      } else {
        this.blocks[this.blocks.length - 1] += part;
      }
      taken += part.length;
      this.stored += part.length;
    }
  }

  public slice(from: number, to: number): string {
    const parts: string[] = [];
    for (let at = from; at < to;) {
      const block = Math.floor(at / OUTPUT_BLOCK_CHARS);
      const start = at % OUTPUT_BLOCK_CHARS;
      const length = Math.min(to - at, OUTPUT_BLOCK_CHARS - start);
      const part = block < this.spilled ? this.readFile(at, length) : (this.blocks[block - this.spilled]?.slice(start, start + length) ?? '');
      assert(part.length === length, 'OutputLog.slice: within what was printed');
      parts.push(part);
      at += length;
    }
    return parts.join('');
  }

  /** Lets go of the file: the terminal is closed. */
  public remove(): void {
    if (this.handle !== undefined) {
      fs.closeSync(this.handle);
      this.handle = undefined;
      fs.rmSync(this.file, { force: true });
    }
  }

  // Moves the oldest blocks out while the window is full.
  private spill(): void {
    while (this.blocks.length * OUTPUT_BLOCK_CHARS >= OUTPUT_MEMORY_CHARS) {
      const oldest = this.blocks[0];
      assert(oldest?.length === OUTPUT_BLOCK_CHARS, 'OutputLog.spill: a full block leaves');
      try {
        const bytes = Buffer.from(oldest, 'utf16le');
        const handle = this.open();
        for (let written = 0; written < bytes.length;) {
          written += fs.writeSync(handle, bytes, written, bytes.length - written, this.spilled * bytes.length + written);
        }
      } catch (error: unknown) {
        console.warn(`[terminal] older output stays in memory: ${String(error)}`);
        return;
      }
      this.blocks.shift();
      this.spilled += 1;
    }
  }

  private open(): number {
    if (this.handle === undefined) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      this.handle = fs.openSync(this.file, 'w+', 0o600);
    }
    return this.handle;
  }

  private readFile(from: number, length: number): string {
    const bytes = Buffer.alloc(length * BYTES_PER_CHAR);
    const handle = this.open();
    for (let read = 0; read < bytes.length;) {
      const count = fs.readSync(handle, bytes, read, bytes.length - read, from * BYTES_PER_CHAR + read);
      assert(count > 0, 'OutputLog.readFile: the file holds what was spilled');
      read += count;
    }
    return bytes.toString('utf16le');
  }
}

let logs = 0;

/** A file name of this server's own: it says which process wrote it, so a later one knows what was left behind. */
export function scrollbackFile(folder: string): string {
  logs += 1;
  return path.join(folder, `${process.pid}-${Date.now()}-${logs}.utf16`);
}

/** Removes what servers that no longer run left in `folder`: one that was killed closes nothing. */
export function sweepScrollback(folder: string): void {
  let names: readonly string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return; // Nothing was ever spilled.
  }
  for (const name of names) {
    const owner = Number.parseInt(name, 10);
    if (Number.isSafeInteger(owner) && owner > 0 && !isAlive(owner)) {
      fs.rmSync(path.join(folder, name), { force: true });
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // Not ours to signal still means it runs.
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM';
  }
}
