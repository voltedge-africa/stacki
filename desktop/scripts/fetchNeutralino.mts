#!/usr/bin/env node
// Fetches the Neutralino program for a platform, by default this one: `node desktop/scripts/fetchNeutralino.mts [linux-x64]`.
//
// The programs are not in git. `desktop/neutralino.lock.json` pins the release and the checksum of its archive and of each
// program; anything else is refused. To move to another release, change the version, download it, and write down the new
// checksums, which GitHub also shows beside the archive.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../bridge/shellResult.ts';
import { readZipEntry } from './zipEntry.mts';

const DESKTOP_FOLDER = path.resolve(import.meta.dirname, '..');
const CACHE_FOLDER = path.resolve(DESKTOP_FOLDER, '..', 'node_modules', '.cache', 'neutralino');

interface PinnedProgram {
  readonly version: string;
  readonly archiveUrl: string;
  readonly archiveSha256: string;
  readonly file: string;
  readonly sha256: string;
}

/** The path of the checked program for `platform` (`linux-x64`, `darwin-arm64`, `win32-x64`, …), downloaded when it is not cached. */
export async function fetchNeutralino(platform: string): Promise<string> {
  const pinned = readPin(fs.readFileSync(path.join(DESKTOP_FOLDER, 'neutralino.lock.json'), 'utf8'), platform);
  const file = path.join(CACHE_FOLDER, pinned.version, pinned.file);
  if (fs.existsSync(file) && sha256Of(fs.readFileSync(file)) === pinned.sha256) {
    return file;
  }
  const response = await fetch(pinned.archiveUrl);
  if (!response.ok) {
    throw new Error(`${pinned.archiveUrl} answered ${response.status}`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  requireChecksum(archive, pinned.archiveSha256, pinned.archiveUrl);
  const program = readZipEntry(archive, pinned.file);
  requireChecksum(program, pinned.sha256, pinned.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, program, { mode: 0o755 });
  return file;
}

function readPin(text: string, platform: string): PinnedProgram {
  const lock: unknown = JSON.parse(text);
  const archive = isRecord(lock) ? lock['archive'] : undefined;
  const programs = isRecord(lock) ? lock['programs'] : undefined;
  const program = isRecord(programs) ? programs[platform] : undefined;
  if (!isRecord(lock) || !isRecord(archive) || !isRecord(program)) {
    throw new Error(`neutralino.lock.json has no program for ${platform}`);
  }
  return {
    version: String(lock['version']),
    archiveUrl: String(archive['url']),
    archiveSha256: String(archive['sha256']),
    file: String(program['file']),
    sha256: String(program['sha256']),
  };
}

function requireChecksum(bytes: Buffer, expected: string, name: string): void {
  const actual = sha256Of(bytes);
  if (actual !== expected) {
    throw new Error(`${name} is not the pinned one: sha256 ${actual}, expected ${expected}`);
  }
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(await fetchNeutralino(process.argv[2] ?? `${process.platform}-${process.arch}`));
}
