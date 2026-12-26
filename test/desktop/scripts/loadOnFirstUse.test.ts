// Goal: a module of the packaged server reads what it imports on first use, and behaves as it did before.
// Method: small CommonJS modules shaped as TypeScript compiles them are rewritten, written to a folder and run by
// Node; a module that counts its own loads says when it was read.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import { loadOnFirstUse } from '../../../desktop/scripts/loadOnFirstUse.mts';

const HEAD = '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\n';
const IMPORT_STAR = 'var __importStar = (mod) => (mod && mod.__esModule ? mod : { ...mod, default: mod });\n';

/** A module that counts how many times it was read, in a global the test looks at. */
const COUNTED = `${HEAD}globalThis.loads = (globalThis.loads ?? 0) + 1;
class Box { constructor(value) { this.value = value; } }
exports.Box = Box;
exports.double = (value) => value * 2;
exports.name = "counted";
`;

interface Program {
  readonly run: (file: string) => Record<string, unknown>;
  readonly loads: () => number;
}

/** Writes the modules, each rewritten, and gives a way to run one of them. */
function program(modules: Readonly<Record<string, string>>): Program {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-first-use-'));
  for (const [name, source] of Object.entries(modules)) {
    fs.writeFileSync(path.join(folder, name), loadOnFirstUse(source, name).text);
  }
  Reflect.deleteProperty(globalThis, 'loads');
  const load = createRequire(path.join(folder, 'entry.js'));
  return {
    run: (file) => {
      const loaded: unknown = load(`./${file}`);
      assert.ok(typeof loaded === 'object' && loaded !== null);
      return { ...loaded };
    },
    loads: () => {
      const loads: unknown = Reflect.get(globalThis, 'loads');
      return typeof loads === 'number' ? loads : 0;
    },
  };
}

const call = (value: unknown, ...args: readonly unknown[]): unknown => {
  assert.ok(typeof value === 'function');
  return Reflect.apply(value, undefined, args);
};

test('an import is read when the first line that uses it runs, and once', () => {
  const { run, loads } = program({
    'counted.js': COUNTED,
    'main.js': `${HEAD}const counted_1 = require("./counted");
exports.twice = (value) => (0, counted_1.double)(value);
exports.box = (value) => new counted_1.Box(value).value;
exports.both = () => ({ counted_1 }).counted_1.name;
`,
  });
  const main = run('main.js');
  assert.equal(loads(), 0, 'loading the module that imports it reads nothing');
  assert.equal(call(main['twice'], 4), 8);
  assert.equal(loads(), 1);
  assert.equal(call(main['box'], 'kept'), 'kept', '`new x.Y()` constructs Y, not the import');
  assert.equal(call(main['both']), 'counted', 'a shorthand property still holds the module');
  assert.equal(loads(), 1, 'a second use reads nothing again');
});

test('an import used while the module loads is read then, as before', () => {
  const { run, loads } = program({
    'counted.js': COUNTED,
    'main.js': `${HEAD}${IMPORT_STAR}const counted = __importStar(require("./counted"));
class Wide extends counted.Box {}
exports.wide = new Wide(3).value;
`,
  });
  assert.equal(run('main.js')['wide'], 3);
  assert.equal(loads(), 1);
});

test('what reads a module where it stands is left where it stands', () => {
  const source = `${HEAD}require("./counted");
const { double } = require("./counted");
const path_1 = require("node:path");
const fs = require("fs");
exports.joined = path_1.join("a", String(double(2)), String(typeof fs.readFileSync));
`;
  const rewritten = loadOnFirstUse(source, 'main.js');
  assert.equal(rewritten.text, source, 'an import for its effect, a destructured one and the modules of Node itself are not touched');
  assert.equal(rewritten.deferred, 0);
});

test('an import whose name the file declares again stays as it was', () => {
  const source = `${HEAD}const counted = require("./counted");
const other_1 = require("./counted");
exports.shadowed = (counted) => counted.length;
exports.name = () => other_1.name;
`;
  const rewritten = loadOnFirstUse(source, 'main.js');
  assert.equal(rewritten.redeclared, 1);
  assert.equal(rewritten.deferred, 1);
  assert.ok(rewritten.text.includes('const counted = require("./counted");'), 'the redeclared name keeps its plain import');
  const { run } = program({ 'counted.js': COUNTED, 'main.js': source });
  const main = run('main.js');
  assert.equal(call(main['shadowed'], 'four'), 4, 'the parameter is the parameter');
  assert.equal(call(main['name']), 'counted');
});

test('a word that is only spelled like the import is not a use of it', () => {
  const { run, loads } = program({
    'counted.js': COUNTED,
    'main.js': `${HEAD}const counted_1 = require("./counted");
const holder = { counted_1: "a property", inner: { counted_1() { return "a method"; } } };
exports.property = holder.counted_1;
exports.method = holder.inner.counted_1();
exports.text = "counted_1.double(2)";
exports.real = () => counted_1.double(2);
`,
  });
  const main = run('main.js');
  assert.deepEqual([main['property'], main['method'], main['text']], ['a property', 'a method', 'counted_1.double(2)']);
  assert.equal(loads(), 0);
  assert.equal(call(main['real']), 4);
});

test('two modules that import each other still find each other', () => {
  const { run } = program({
    'left.js': `${HEAD}const right_1 = require("./right");
exports.left = () => "left";
exports.viaRight = () => (0, right_1.right)();
`,
    'right.js': `${HEAD}const left_1 = require("./left");
exports.right = () => \`right of \${(0, left_1.left)()}\`;
`,
  });
  assert.equal(call(run('left.js')['viaRight']), 'right of left');
});

test('every line stays on its line, so a stack trace still names the lines of the build', () => {
  const source = `${HEAD}const counted_1 = require("./counted");\nconst other_1 = require("./counted");\nexports.sum = () => counted_1.double(1) +\n  other_1.double(2);\n`;
  const rewritten = loadOnFirstUse(source, 'main.js').text;
  assert.equal(rewritten.split('\n').length, source.split('\n').length);
});
