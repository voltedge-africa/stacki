// Goal: a stripped module is the same program, on the same lines, holding nothing only a reader wanted.
// Method: sources with the constructs a careless strip breaks, read back as text and run.

import assert from 'node:assert/strict';
import * as vm from 'node:vm';
import { test } from 'vite-plus/test';
import { stripSource } from '../../../desktop/scripts/stripSource.mts';

const run = (source: string): unknown => vm.runInNewContext(source, {});

const SOURCE = `#!/usr/bin/env node
/*! licence */
/** Documentation — with a dash. */
const text = 'not // a comment, not /* one */ either'; // trailing
const pattern = /\\/*[/]*/g
const joined = \`a \${ text /* inside */ }
    indented \${1}\`
function value() {
    return /* why */ [text, pattern.source, joined, 'é — \\— \\\\—']
}
value()
`;

test('the program answers as before, from the same lines, without its comments and indentation', () => {
  const stripped = stripSource(SOURCE, 'module.js');
  const body = (source: string): string => source.slice(source.indexOf('\n'));
  // As text: the arrays are another realm's.
  assert.equal(JSON.stringify(run(body(stripped))), JSON.stringify(run(body(SOURCE))));
  assert.equal(stripped.split('\n').length, SOURCE.split('\n').length);
  assert.ok(stripped.startsWith('#!/usr/bin/env node\n/*! licence */\n'));
  assert.doesNotMatch(stripped, /Documentation|trailing|inside|why/);
  assert.match(stripped, /\nreturn \[/);
  assert.match(stripped, /\n {4}indented/, 'what a template holds is its own');
});

test('a module with a wide character in a string is left narrow, and a file of translations is not', () => {
  assert.doesNotMatch(stripSource(`// —\nconst dash = 'one — in a long enough line of a module';`, 'module.js'), /[^\u0000-\u00ff]/);
  assert.equal(stripSource(`const word = '中文中文中文';`, 'module.js'), `const word = '中文中文中文';`);
});

test('a file that is not a program is left alone', () => {
  assert.equal(stripSource('const = ; // ?', 'broken.js'), 'const = ; // ?');
});

test('a hint the dev server reads stays where it is', () => {
  assert.match(stripSource('const load = (key) => import(/* @vite-ignore */ key);', 'route.js'), /import\(\/\* @vite-ignore \*\/ *key\)/);
});
