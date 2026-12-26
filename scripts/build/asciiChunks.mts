// Writes each of the renderer's scripts in whichever form takes less memory: ASCII, or its own characters (vite.config.mts).
//
// A browser keeps a script's source in memory for as long as the page lives: one byte per character while every
// character is narrow, two for the whole file as soon as one is not. A single "…" doubled a chunk of a megabyte. Written
// as escapes, those characters cost nothing: 9 MB (9%) less on WebKitGTK for a window with a project open.
//
// The bundler has an option for that (`asciiOnly`), but it applies to every chunk. An escape is six characters, so a
// catalog in Arabic, Hindi or Russian grows past what two bytes each would take: with everything escaped, the Arabic
// window was 10 MB larger. So the bundler writes the characters themselves and each chunk that has any is tried here.

import { minifySync, type Plugin } from 'vite-plus';
import { assert } from '../policy/assert.mts';

// ASCII, spelled as its last printable character: the control characters below it are ASCII too.
const NOT_ASCII = /[^\0-~]/;

/** `code`, or the same program in ASCII when that takes less memory than two bytes for each character of `code`. */
export function inLessMemory(fileName: string, code: string): string {
  if (!NOT_ASCII.test(code)) {
    return code;
  }
  // Only printed again: the bundler has already shortened it.
  const printed = minifySync(fileName, code, { module: true, compress: false, mangle: false, codegen: { removeWhitespace: true, asciiOnly: true } });
  assert(printed.errors.length === 0, `asciiChunks: the bundler's own output parses (${fileName})`);
  return printed.code.length < code.length * 2 ? printed.code : code;
}

export const asciiChunks: Plugin = {
  name: 'webstudio-ascii-chunks',
  apply: 'build',
  generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === 'chunk') {
        chunk.code = inLessMemory(chunk.fileName, chunk.code);
      }
    }
  },
};
