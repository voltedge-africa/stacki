// Goal: what the packaging scripts take from outside is read correctly and refused when it is not what was pinned.
// Method: a zip archive and a Windows program header made here. Making a whole app downloads Neutralino, so that is the
// smoke test's (desktop/scripts/smokeTest.mts).

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { test } from 'vite-plus/test';
import { isRecord } from '../../../desktop/bridge/shellResult.ts';
import { asWindowsGuiProgram } from '../../../desktop/scripts/packageApp.mts';
import { minifyCompiler } from '../../../desktop/scripts/stageServer.mts';
import { readZipEntry } from '../../../desktop/scripts/zipEntry.mts';
import { repoPath } from '../../helpers/sources.ts';

function zipOf(files: Readonly<Record<string, string>>): Buffer {
  const bodies: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const packed = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    bodies.push(local, Buffer.from(name), packed);
    directory.push(entry, Buffer.from(name));
    offset += local.length + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, ...directory, end]);
}

test('a file is read out of a zip archive by its exact name', () => {
  const archive = zipOf({ 'neutralino-linux_x64': 'first', 'neutralino-win_x64.exe': 'second' });
  assert.equal(readZipEntry(archive, 'neutralino-win_x64.exe').toString(), 'second');
  assert.equal(readZipEntry(archive, 'neutralino-linux_x64').toString(), 'first');
  assert.throws(() => readZipEntry(archive, 'neutralino'), /has no neutralino/);
  assert.throws(() => readZipEntry(Buffer.from('not an archive at all, really'), 'a'), /not a zip/);
});

test('a Windows runtime is marked as a program with a window, and nothing else changes', () => {
  const program = Buffer.alloc(512, 7);
  program.writeUInt32LE(0x80, 0x3c);
  program.write('PE\0\0', 0x80, 'latin1');
  program.writeUInt16LE(3, 0x80 + 0x5c);
  const changed = asWindowsGuiProgram(program);
  assert.equal(changed.readUInt16LE(0x80 + 0x5c), 2);
  changed.writeUInt16LE(3, 0x80 + 0x5c);
  assert.deepEqual(changed, program);
  assert.throws(() => asWindowsGuiProgram(Buffer.alloc(512)), /not a Windows program/);
});

test('every pinned program has a checksum of its own', () => {
  const lock: unknown = JSON.parse(fs.readFileSync(repoPath('desktop/neutralino.lock.json'), 'utf8'));
  assert.ok(isRecord(lock) && isRecord(lock['programs']) && isRecord(lock['archive']));
  assert.ok(String(lock['archive']['url']).includes(`/v${String(lock['version'])}/`));
  const sums = Object.values(lock['programs']).map((program) => (isRecord(program) ? String(program['sha256']) : ''));
  assert.equal(new Set(sums).size, 5);
  assert.ok(sums.every((sum) => /^[0-9a-f]{64}$/.test(sum)));
});

test('the minified compiler is smaller and answers as it did', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-compiler-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const require = createRequire(import.meta.url);
  const file = path.join(folder, 'typescript.js');
  fs.copyFileSync(require.resolve('typescript'), file);
  const sizeBefore = fs.statSync(file).size;
  minifyCompiler(file);
  assert.ok(fs.statSync(file).size < sizeBefore / 2);
  const minified: unknown = require(file);
  assert.ok(typeof minified === 'object' && minified !== null && 'transpile' in minified && typeof minified.transpile === 'function');
  assert.equal(Reflect.apply(minified.transpile, minified, ['const a: number = 1;']), 'var a = 1;\n');
});
