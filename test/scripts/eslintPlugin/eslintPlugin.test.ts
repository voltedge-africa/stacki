// Goal: pin the behavior of every rule in the local lint plugin
// (scripts/eslintPlugin/), which turns AGENTS.md rules into lint errors.
// Method: Oxlint's own RuleTester, registering its cases with Vitest, feeds each rule source
// snippets parsed as TypeScript with JSX. Every rule gets the positive space it must
// accept — including each documented exemption — and the negative space it
// must reject, with the message id pinned so a changed diagnosis is a failure.
// A rule's fixer, where it has one, is pinned by its output.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, it } from 'vite-plus/test';
import { RuleTester } from 'vite-plus/lint/plugins-dev';
import { rules } from '../../../scripts/eslintPlugin/index.mts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';

type LintRule = Parameters<RuleTester['run']>[1];
type Options = NonNullable<RuleTester.ValidTestCase['options']>;
interface Case {
  readonly code: string;
  readonly filename?: string;
  readonly options?: Readonly<Options>;
}
interface RejectedCase extends Case {
  readonly errors: readonly RuleTester.Error[];
  readonly output?: string;
}

RuleTester.describe = (name, body) => {
  describe(name, body);
};
RuleTester.it = (name, body) => {
  it(name, body);
};

const ruleTester = new RuleTester({ languageOptions: { sourceType: 'module', parserOptions: { lang: 'tsx' } } });

// The rules are typed for ESLint, whose plugin API Oxlint loads: Oxlint asks of a rule only that it can be created.
const isLintRule = (rule: unknown): rule is LintRule => typeof rule === 'object' && rule !== null && 'create' in rule && typeof rule.create === 'function';

const accepted = ({ options, ...rest }: Case): RuleTester.ValidTestCase => ({ ...rest, ...(options === undefined ? {} : { options: [...options] }) });

const tester = {
  run(name: string, rule: unknown, cases: { readonly valid: readonly (string | Case)[]; readonly invalid: readonly RejectedCase[] }): void {
    if (!isLintRule(rule)) {
      throw new Error(`${name} is no lint rule`);
    }
    ruleTester.run(name, rule, {
      valid: cases.valid.map((item) => (typeof item === 'string' ? item : accepted(item))),
      invalid: cases.invalid.map((item) => ({ ...accepted(item), errors: [...item.errors] })),
    });
  },
};

const NAMING = {
  words: { el: 'element', src: 'source', e: 'event or error', err: 'error' },
  quantityWords: ['depth', 'ms'],
};
const NAMING_OPTIONS: Options = [NAMING];

tester.run('naming', rules.naming, {
  valid: [
    { code: 'const element = document.body;', options: NAMING_OPTIONS },
    { code: 'for (let i = 0; i < 3; i += 1) {}', options: NAMING_OPTIONS },
    // Property keys mirror external shapes and are not ours to name.
    { code: 'const image = { src: "a.png" }; image.src;', options: NAMING_OPTIONS },
    { code: 'const depthMax = 3;', options: NAMING_OPTIONS },
    // A lone qualifier names nothing to reorder.
    { code: 'const max = 3;', options: NAMING_OPTIONS },
    { code: 'const maxWidth = 3;', options: NAMING_OPTIONS },
    { code: 'export const err = 1;', options: [{ ...NAMING, allowedNames: ['err'] }] },
    { code: 'import { err } from "./result";', options: NAMING_OPTIONS },
  ],
  invalid: [
    { code: 'const el = 1;', options: NAMING_OPTIONS, errors: [{ messageId: 'abbreviation' }] },
    {
      code: 'const srcPath = 1;',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'const SRC_PATH = 1;',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'try {} catch (err) {}',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'list.forEach((e) => e);',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'function load({ src }: { src: string }) {}',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'const [first, el] = pair;',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'interface ElProps {}',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'abbreviation' }],
    },
    {
      code: 'const maxDepth = 3;',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'qualifierFirst' }],
    },
    {
      code: 'const MAX_LATENCY_MS = 3;',
      options: NAMING_OPTIONS,
      errors: [{ messageId: 'qualifierFirst' }],
    },
  ],
});

tester.run('no-boolean-parameter', rules['no-boolean-parameter'], {
  valid: [
    'function load(options: { readonly force?: boolean }) {}',
    'function setOpen(open: boolean) {}',
    'list.filter((keep: boolean) => keep);',
    'const view = <input onChange={(checked: boolean) => checked} />;',
    'function load(count: number) {}',
  ],
  invalid: [
    {
      code: 'function load(force: boolean) {}',
      errors: [{ messageId: 'booleanParameter', data: { name: 'force' } }],
    },
    {
      code: 'const load = (path: string, force?: boolean | undefined) => path;',
      errors: [{ messageId: 'booleanParameter' }],
    },
    { code: 'function load(force: true | false) {}', errors: [{ messageId: 'booleanParameter' }] },
    // A setter with a second parameter is no longer self-describing.
    {
      code: 'function setOpen(open: boolean, animate: boolean) {}',
      errors: [{ messageId: 'booleanParameter' }, { messageId: 'booleanParameter' }],
    },
    {
      code: 'function load(force = false, enabled: boolean) {}',
      errors: [{ messageId: 'booleanParameter', data: { name: 'enabled' } }],
    },
  ],
});

tester.run('bounded-recursion', rules['bounded-recursion'], {
  valid: [
    'function walk(node, depth) {\n' + '  assert(depth <= LIMITS.treeDepthMax, "deep");\n' + '  walk(node, depth + 1);\n' + '}',
    'function walk(node, depth) {\n' + '  if (depth + 1 > LIMITS.treeDepthMax) { return; }\n' + '  walk(node, depth + 1);\n' + '}',
    'function visit(node, state) {\n' + '  if (state.depth > LIMITS.treeDepthMax) { return; }\n' + '  visit(node, state);\n' + '}',
    'function once() { return other(); }',
    // A property's key is not in scope: these call the global or outer binding.
    'const timers = { setTimeout: (callback, ms) => setTimeout(callback, ms) };',
    'useScrub({ onCommit: () => { onCommit(); } });',
    'class Branches { park() { return park(this.name); } }',
    'function walk(node, depth) {\n' + '  assert(depth < PARSE_LIMITS.depthMax, "deep");\n' + '  walk(node, depth + 1);\n' + '}',
  ],
  invalid: [
    { code: 'function walk(node) { walk(node.child); }', errors: [{ messageId: 'unbounded' }] },
    {
      code: 'const visit = (node) => { node.children.forEach((child) => visit(child)); };',
      errors: [{ messageId: 'unbounded' }],
    },
    {
      code: 'class Tree { walk(node) { this.walk(node.child); } }',
      errors: [{ messageId: 'unbounded' }],
    },
    // A bound on something other than depth bounds nothing.
    {
      code: 'function walk(node, count) {\n' + '  assert(count <= LIMITS.treeNodesMax, "n");\n' + '  walk(node, count);\n' + '}',
      errors: [{ messageId: 'unbounded' }],
    },
  ],
});

tester.run('no-null', rules['no-null'], {
  valid: [
    'const value = undefined;',
    'if (element === null) {}',
    'if (match !== null) {}',
    'const ref = useRef<HTMLDivElement>(null);',
    'JSON.stringify(value, null, 2);',
    'const map = Object.create(null);',
    'history.replaceState(null, "", url);',
  ],
  invalid: [
    { code: 'const value = null;', errors: [{ messageId: 'nullLiteral' }] },
    { code: 'function find() { return null; }', errors: [{ messageId: 'nullLiteral' }] },
    { code: 'if (value == null) {}', errors: [{ messageId: 'nullLiteral' }] },
    {
      code: 'let value: string | null;',
      errors: [{ messageId: 'nullType' }],
    },
    { code: 'JSON.stringify(null);', errors: [{ messageId: 'nullLiteral' }] },
    { code: 'useRef<HTMLDivElement | null>(null);', errors: [{ messageId: 'nullType' }] },
  ],
});

tester.run('catch-unknown', rules['catch-unknown'], {
  valid: ['try {} catch (error: unknown) {}', 'try {} catch {}'],
  invalid: [
    {
      code: 'try {} catch (error) {}',
      output: 'try {} catch (error: unknown) {}',
      errors: [{ messageId: 'untyped' }],
    },
  ],
});

tester.run('no-compound-assert', rules['no-compound-assert'], {
  valid: ['assert(a); assert(b);', 'assert(a || b, "either");', 'check(a && b);'],
  invalid: [{ code: 'assert(a && b, "both");', errors: [{ messageId: 'compound' }] }],
});

tester.run('no-unbounded-loop', rules['no-unbounded-loop'], {
  valid: ['while (index < count) {}', 'for (let i = 0; i < 3; i += 1) {}', 'do {} while (more);'],
  invalid: [
    { code: 'while (true) {}', errors: [{ messageId: 'unbounded' }] },
    { code: 'for (;;) {}', errors: [{ messageId: 'unbounded' }] },
    { code: 'do {} while (1);', errors: [{ messageId: 'unbounded' }] },
  ],
});

tester.run('division-intent', rules['division-intent'], {
  valid: ['const middle = list[Math.floor(list.length / 2)];', 'const ratio = width / height;', 'text.slice(0, Math.ceil(text.length / 2));'],
  invalid: [
    { code: 'const middle = list[list.length / 2];', errors: [{ messageId: 'bareDivision' }] },
    { code: 'text.slice(0, text.length / 2);', errors: [{ messageId: 'bareDivision' }] },
    { code: 'new Array(size / 2);', errors: [{ messageId: 'bareDivision' }] },
  ],
});

tester.run('comment-sentence', rules['comment-sentence'], {
  valid: [
    '// A sentence.\nconst a = 1;',
    '// A sentence that\n// continues here.\nconst a = 1;',
    '// `loadURL` opens the page.\nconst a = 1;',
    '// loadURL opens the page.\nconst a = 1;',
    '// Lists follow:\n// - one\n// - two\nconst a = 1;',
    'const a = 1; // an end-of-line phrase',
    '// --- Section ---\nconst a = 1;',
    '// eslint-disable-next-line no-console -- demo\nconst a = 1;',
    '// Ends with code: `a.b()`\nconst a = 1;',
  ],
  invalid: [
    { code: '//No space.\nconst a = 1;', errors: [{ messageId: 'space' }] },
    { code: '// lower case.\nconst a = 1;', errors: [{ messageId: 'capital' }] },
    { code: '// No stop\nconst a = 1;', errors: [{ messageId: 'terminal' }] },
    { code: '// Two lines\n// and no stop\nconst a = 1;', errors: [{ messageId: 'terminal' }] },
  ],
});

// A blanket `eslint-disable` suppresses this rule too, so the policy scan
// holds that case (test/scripts/policy/policyScan.test.ts).
tester.run('require-disable-reason', rules['require-disable-reason'], {
  valid: ['// eslint-disable-next-line no-console -- the CLI prints\nconsole.log(1);', '/* eslint-disable no-console -- the CLI prints */'],
  invalid: [
    {
      code: '// eslint-disable-next-line no-console\nconsole.log(1);',
      errors: [{ messageId: 'missingReason' }],
    },
    { code: '/* eslint-disable no-console */', errors: [{ messageId: 'missingReason' }] },
  ],
});

tester.run('no-enum', rules['no-enum'], {
  valid: ['const STATUSES = ["draft", "done"] as const;'],
  invalid: [{ code: 'enum Status { Draft }', errors: [{ messageId: 'enum' }] }],
});

// The custom dropdown is a component, so its name and its props are untouched;
// only the intrinsic element and a created select element are native ones.
tester.run('no-native-select', rules['no-native-select'], {
  valid: [
    'const view = <Dropdown value="a" options={[]} onChange={(value: string) => value} />;',
    'const view = <option value="a">A</option>;',
    'const view = <Select />;',
    'const view = <ui.select />;',
    'document.createElement("div");',
    'document.createElement(tag);',
    'document.createElement(`${tag}`);',
    'document.querySelector("select");',
    'createElement();',
  ],
  invalid: [
    { code: 'const view = <select value="a" onChange={() => undefined} />;', errors: [{ messageId: 'nativeSelect' }] },
    { code: 'const view = <select><option>A</option></select>;', errors: [{ messageId: 'nativeSelect' }] },
    { code: 'document.createElement("select");', errors: [{ messageId: 'nativeSelect' }] },
    { code: "document.createElement('SELECT');", errors: [{ messageId: 'nativeSelect' }] },
    { code: 'document.createElement(`select`);', errors: [{ messageId: 'nativeSelect' }] },
    { code: 'React.createElement("select", { value: "a" });', errors: [{ messageId: 'nativeSelect' }] },
    { code: 'createElement("select");', errors: [{ messageId: 'nativeSelect' }] },
  ],
});

// A bound's name says nothing about where it comes from: the rule follows it to its declaration, in this module or an
// imported one (boundDeclarations.mts). A platform's own ceiling is no cap; a number chosen here is, under any name.
const boundsFolder = longTemporaryFolder('webstudio-lint-bounds-');
afterAll(() => fs.rmSync(boundsFolder, { recursive: true, force: true }));
fs.writeFileSync(
  path.join(boundsFolder, 'limits.ts'),
  'export const PLATFORM_LIMITS = { arrayLengthMax: 4294967295 } as const;\nexport const LIMITS = { nodesMax: PLATFORM_LIMITS.arrayLengthMax, rowsMax: 5000 } as const;\n',
);
const boundCase = (code: string) => ({
  code: `import { LIMITS } from './limits';\n${code}`,
  filename: path.join(boundsFolder, 'sample.ts'),
  options: [{ exceptions: [] }],
});

tester.run('no-fixed-user-content-cap (declarations)', rules['no-fixed-user-content-cap'], {
  valid: [boundCase('assert(nodes.length <= LIMITS.nodesMax, "the platform ends here");')],
  invalid: [{ ...boundCase('assert(rows.length <= LIMITS.rowsMax, "bounded");'), errors: [{ messageId: 'fixedCap' }] }],
});

const NO_ASSERTIONS = [
  { selector: 'TSAsExpression', message: 'Parse it.' },
  { selector: 'CallExpression[callee.name="printPage"]', message: 'Edit in place.' },
];

tester.run('no-restricted-syntax', rules['no-restricted-syntax'], {
  valid: [{ code: 'const page = parsePage(input);', options: NO_ASSERTIONS }, 'const page = input as Page;'],
  invalid: [
    { code: 'const page = input as Page;', options: NO_ASSERTIONS, errors: [{ messageId: 'restricted', data: { message: 'Parse it.' } }] },
    { code: 'printPage(page);', options: NO_ASSERTIONS, errors: [{ messageId: 'restricted', data: { message: 'Edit in place.' } }] },
    // Two bans on one selector both report.
    {
      code: 'const page = input as Page;',
      options: [
        { selector: 'TSAsExpression', message: 'One.' },
        { selector: 'TSAsExpression', message: 'Two.' },
      ],
      errors: [{ message: 'One.' }, { message: 'Two.' }],
    },
  ],
});

const NO_EXCEPTIONS: Options = [{ exceptions: [] }];
const ALLOWED_DEPTH: Options = [{ exceptions: [{ kind: 'outside-world', bound: 'PASTE_LIMITS.depthMax', reason: 'The browser parser nests no deeper.' }] }];

tester.run('no-fixed-user-content-cap', rules['no-fixed-user-content-cap'], {
  valid: [
    // A bound derived from the input: the nodes the walk was given.
    { code: 'assert(index < nodesGiven, "the walk visits each node once");', options: NO_EXCEPTIONS },
    { code: 'if (index >= nodes.length) { return undefined; }', options: NO_EXCEPTIONS },
    // The platform's own ceilings are no cap.
    { code: 'assert(source.length <= PLATFORM_LIMITS.stringUnitsMax, "a string");', options: NO_EXCEPTIONS },
    { code: 'if (items.length > 4294967295) { throw new Error("x"); }', options: NO_EXCEPTIONS },
    // Small literals are structural, not sizes.
    { code: 'if (parts.length > 2) { return undefined; }', options: NO_EXCEPTIONS },
    // Not a guard: a comparison that neither asserts nor leaves.
    { code: 'const over = nodes.length > LIMITS.nodesMax;', options: NO_EXCEPTIONS },
    { code: 'if (nodes.length > LIMITS.nodesMax) { log(); }', options: NO_EXCEPTIONS },
    // Not a quantity on the other side.
    { code: 'if (timeoutMs > TIMEOUT_MAX) { return; }', options: NO_EXCEPTIONS },
    // Listed with its outside-world reason.
    { code: 'assert(depth <= PASTE_LIMITS.depthMax, "bounded");', options: ALLOWED_DEPTH },
  ],
  invalid: [
    { code: 'assert(nodes.length <= LIMITS.nodesMax, "bounded");', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    { code: 'if (entries.length > 5000) { return err("too many"); }', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    { code: 'for (const row of rows) { if (count >= ROWS_MAX) { break; } }', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    { code: 'if (depth + 1 > PASTE_LIMITS.depthMax) { throw new Error("deep"); }', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    { code: 'assert(!(index >= LIMITS.treeDepthMax * 4), "x");', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    { code: 'if (ok && text.length > TEXT_CHARS_MAX) { return undefined; }', options: NO_EXCEPTIONS, errors: [{ messageId: 'fixedCap' }] },
    // An exception names its bound exactly.
    { code: 'assert(depth <= PASTE_LIMITS.nodesMax, "bounded");', options: ALLOWED_DEPTH, errors: [{ messageId: 'fixedCap' }] },
  ],
});

tester.run('no-partial-parameter', rules['no-partial-parameter'], {
  valid: ['function update(fields: Pick<Project, "title">) {}', 'type Draft = Partial<Project>;'],
  invalid: [
    { code: 'function update(fields: Partial<Project>) {}', errors: [{ messageId: 'partial' }] },
    {
      code: 'const update = (fields: Partial<Project>) => fields;',
      errors: [{ messageId: 'partial' }],
    },
  ],
});

tester.run('no-overloads', rules['no-overloads'], {
  valid: ['function parse(input: string | number) {}', 'declare function external(): void;'],
  invalid: [
    {
      code: 'function parse(input: string): string;\n' + 'function parse(input: unknown) { return input; }',
      errors: [{ messageId: 'overload' }],
    },
    {
      code: 'class Parser {\n' + '  parse(input: string): string;\n' + '  parse(input: unknown) { return input; }\n' + '}',
      errors: [{ messageId: 'overload' }],
    },
  ],
});

tester.run('callback-last', rules['callback-last'], {
  valid: ['function watch(path: string, onChange: () => void) {}', 'function both(onStart: () => void, onEnd: () => void) {}'],
  invalid: [
    {
      code: 'function watch(onChange: () => void, path: string) {}',
      errors: [{ messageId: 'callbackNotLast' }],
    },
  ],
});

// The layer order and edges are given here as options, as lintConfig.mts
// gives them; each case names the file it lints, since the verdict depends on
// where the importing module sits. Sample paths name no real file.
const LAYER_OPTIONS: Options = [
  {
    repository: process.cwd(),
    root: 'src',
    layers: ['lib', 'editor', 'features', 'app'],
    featureLayer: 'features',
    featureEdges: { left: ['features/right/Shared'] },
    outside: ['shared'],
    outsideEdges: { 'app/Shell': ['electron/reader'] },
  },
];
const layerCase = (file: string, code: string) => ({
  code,
  filename: path.join(process.cwd(), file),
  options: LAYER_OPTIONS,
});

tester.run('source-layers', rules['source-layers'], {
  valid: [
    layerCase('src/features/left/Panel.tsx', "import { a } from '../../lib/sample';"),
    layerCase('src/features/left/Panel.tsx', "import { a } from './model';"),
    layerCase('src/features/left/Panel.tsx', "import './panel.css';"),
    layerCase('src/features/left/Panel.tsx', "import { a } from '../right/Shared';"),
    layerCase('src/features/left/Panel.tsx', "import { a } from '../../../shared/sample';"),
    layerCase('src/features/left/Panel.tsx', "import React from 'react';"),
    layerCase('src/app/Shell.tsx', "import { a } from '../../electron/reader';"),
    layerCase('src/main.tsx', "import Shell from './app/Shell';"),
    // Files outside the root are not the renderer's.
    layerCase('electron/sample.ts', "import { a } from '../src/app/Shell';"),
  ],
  invalid: [
    {
      ...layerCase('src/lib/sample.ts', "import { a } from '../editor/model';"),
      errors: [{ messageId: 'layerOrder' }],
    },
    {
      ...layerCase('src/editor/model.ts', "export { a } from '../app/Shell';"),
      errors: [{ messageId: 'layerOrder' }],
    },
    {
      ...layerCase('src/editor/model.ts', "const panel = import('../features/left/Panel');"),
      errors: [{ messageId: 'layerOrder' }],
    },
    {
      ...layerCase('src/features/left/Panel.tsx', "import { a } from '../right/Private';"),
      errors: [{ messageId: 'crossFeature' }],
    },
    {
      ...layerCase('src/features/right/Panel.tsx', "import { a } from '../left/Panel';"),
      errors: [{ messageId: 'crossFeature' }],
    },
    {
      ...layerCase('src/features/left/Panel.tsx', "import { a } from '../../../electron/reader';"),
      errors: [{ messageId: 'outsideRoot' }],
    },
    {
      ...layerCase('src/editor/model.ts', "import { a } from '../main';"),
      errors: [{ messageId: 'layerOrder' }],
    },
    {
      ...layerCase('src/features/left/Panel.tsx', "import { a } from './model.ts';"),
      errors: [{ messageId: 'extension' }],
    },
    {
      ...layerCase('src/features/left/Panel.tsx', "import type { A } from './model.js';"),
      errors: [{ messageId: 'extension' }],
    },
  ],
});

// The area shape (the main process): each area imports only those listed.
const AREA_OPTIONS: Options = [
  {
    repository: process.cwd(),
    root: 'electron',
    outside: ['shared'],
    areas: { main: ['*'], lib: [], parse: ['lib'], documents: ['lib', 'parse'] },
  },
];
const areaCase = (file: string, code: string) => ({
  code,
  filename: path.join(process.cwd(), file),
  options: AREA_OPTIONS,
});

tester.run('source-layers (areas)', rules['source-layers'], {
  valid: [
    areaCase('electron/documents/sample.ts', "import { a } from '../parse/sample';"),
    areaCase('electron/documents/sample.ts', "import { a } from './other';"),
    areaCase('electron/main.ts', "import { a } from './documents/sample';"),
    areaCase('electron/lib/sample.ts', "import { a } from '../../shared/sample';"),
  ],
  invalid: [
    {
      ...areaCase('electron/parse/sample.ts', "import { a } from '../documents/sample';"),
      errors: [{ messageId: 'areaEdge' }],
    },
    {
      ...areaCase('electron/lib/sample.ts', "import { a } from '../parse/sample';"),
      errors: [{ messageId: 'areaEdge' }],
    },
    {
      // An area the config does not list imports nothing outside itself.
      ...areaCase('electron/unlisted/sample.ts', "import { a } from '../lib/sample';"),
      errors: [{ messageId: 'areaEdge' }],
    },
    {
      ...areaCase('electron/lib/sample.ts', "import { a } from '../../src/sample';"),
      errors: [{ messageId: 'outsideRoot' }],
    },
  ],
});
