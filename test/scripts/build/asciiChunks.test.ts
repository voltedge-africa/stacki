// Goal: the renderer's scripts are written in whichever form takes less memory, and mean the same in both.
// Method: hand the printer small programs, look at the form it chose, and evaluate what it printed.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { inLessMemory } from '../../../scripts/build/asciiChunks.mts';

const NOT_ASCII = /[^\0-~]/;

async function textOf(code: string): Promise<unknown> {
  const loaded: unknown = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  return typeof loaded === 'object' && loaded !== null ? Reflect.get(loaded, 'text') : undefined;
}

test('a program with a few wide characters becomes ASCII and keeps its text', async () => {
  // An ellipsis, an emoji outside the basic plane, and a backslash-u that is text and must stay text.
  const code = 'export const text=`Loading the whole project… \u{1f600} ${1+1} \\\\u0645 and a good deal of plain English after it`;';
  const printed = inLessMemory('en.js', code);
  assert.ok(!NOT_ASCII.test(printed), printed);
  assert.equal(await textOf(printed), await textOf(code));
});

test('a program that is mostly another script keeps its own characters', () => {
  const code = 'export const text=`مرحبا بكم في هذا المشروع الجديد`;';
  assert.equal(inLessMemory('ar.js', code), code);
});

test('a program in ASCII is left exactly as it was', () => {
  const code = 'export const text = `plain` ;';
  assert.equal(inLessMemory('plain.js', code), code);
});
