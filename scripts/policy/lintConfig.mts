// The lint policy: the `lint` block of vite.config.mts, which `vp lint` (Oxlint) reads.
//
// The rules AGENTS.md
// states that Oxlint does not ship live in the local plugin, scripts/eslintPlugin/, which Oxlint
// loads through its ESLint-compatible plugin API without a build step.
//
// Every rule is an error, and every run uses --max-warnings 0: a finding either blocks the change
// or carries a stated reason in an eslint-disable comment. Oxlint's own categories are off, so
// what is checked is exactly what is written here and an Oxlint update adds nothing by itself.
//
// The type-aware rules (`typescript/no-unsafe-*` and the others marked below) run in Oxlint's
// TypeScript engine, not in the plugin: a JavaScript plugin sees syntax only.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { UserConfig } from 'vite-plus';
import { lintIgnoresFor, localExcludedPaths } from './gitExcludes.mts';

type LintConfig = NonNullable<UserConfig['lint']>;
type Rules = NonNullable<LintConfig['rules']>;

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// AGENTS.md rule 11: the fixed bounds the outside world imposes on user content, each with its reason.
const USER_CONTENT_CAP_ALLOWLIST: unknown = JSON.parse(readFileSync(path.join(ROOT, 'test/helpers/userContentCapAllowlist.json'), 'utf8'));

// AGENTS.md §12: no abbreviations. Word → what to write instead. Checked word
// by word on every declared name (scripts/eslintPlugin/naming.mts). Loop
// counters i, j, k are the stated exception; x, y, z are coordinates, not
// abbreviations. `attr` and `env` are left alone: they are the platform's own
// vocabulary (the DOM's Attr, process.env).
const ABBREVIATIONS = {
  a: 'a descriptive name (left, first, …)',
  arr: 'array, or what it lists',
  b: 'a descriptive name (right, second, …)',
  btn: 'button',
  c: 'a descriptive name',
  calc: 'calculate',
  cb: 'callback',
  cfg: 'config',
  ctx: 'context',
  cur: 'current',
  curr: 'current',
  d: 'a descriptive name',
  def: 'definition',
  defs: 'definitions',
  desc: 'description',
  dest: 'target',
  dir: 'directory',
  dirs: 'directories',
  doc: 'document',
  e: 'event or error',
  el: 'element',
  elem: 'element',
  err: 'error',
  ev: 'event',
  evt: 'event',
  f: 'a descriptive name',
  fn: 'callback, handler, or what it computes',
  g: 'a descriptive name',
  h: 'height',
  idx: 'index',
  k: 'key',
  l: 'a descriptive name',
  len: 'length',
  m: 'a descriptive name (match, …)',
  msg: 'message',
  n: 'count, or what it counts',
  num: 'number, or what it counts',
  o: 'a descriptive name',
  obj: 'object, or what it holds',
  opt: 'option',
  opts: 'options',
  p: 'a descriptive name',
  pct: 'percent',
  pos: 'position',
  prev: 'previous',
  q: 'query',
  r: 'a descriptive name',
  req: 'request',
  res: 'result or response',
  s: 'a descriptive name (text, …)',
  sel: 'selection or selector',
  src: 'source',
  str: 'text, or what it spells',
  t: 'a descriptive name',
  temp: 'temporary, or what it holds',
  tmp: 'temporary, or what it holds',
  u: 'a descriptive name',
  util: 'utility',
  utils: 'utilities',
  v: 'value',
  val: 'value',
  w: 'width',
};
// Quantities whose `max`/`min` prefix is a misplaced qualifier (§12:
// latencyMsMax, not maxLatencyMs).
const QUANTITY_WORDS = [
  'bytes',
  'chars',
  'columns',
  'count',
  'depth',
  'entries',
  'height',
  'items',
  'length',
  'lines',
  'ms',
  'nodes',
  'px',
  'retries',
  'rows',
  'seconds',
  'size',
  'width',
];
const NAMING = { words: ABBREVIATIONS, quantityWords: QUANTITY_WORDS };

// Rules that read syntax only, so they hold for JavaScript and TypeScript
// alike. Type-aware and TypeScript-syntax rules join in the TS block.
const WEBSTUDIO_SYNTAX_RULES: Rules = {
  'webstudio/bounded-recursion': 'error',
  'webstudio/comment-sentence': 'error',
  'webstudio/division-intent': 'error',
  'webstudio/naming': ['error', NAMING],
  'webstudio/no-compound-assert': 'error',
  'webstudio/no-null': 'error',
  'webstudio/no-unbounded-loop': 'error',
  'webstudio/require-disable-reason': 'error',
};
const WEBSTUDIO_TYPESCRIPT_RULES: Rules = {
  ...WEBSTUDIO_SYNTAX_RULES,
  'webstudio/callback-last': 'error',
  'webstudio/catch-unknown': 'error',
  'webstudio/no-boolean-parameter': 'error',
  'webstudio/no-enum': 'error',
  'webstudio/no-overloads': 'error',
  'webstudio/no-partial-parameter': 'error',
};

// no-restricted-syntax lists replace each other between config blocks rather
// than merging, so each group is defined once and composed per block below.

// `as const` is the canonical way to keep literal unions (§5). Reject all
// other assertion syntax while allowing that one language construct.
const NO_ASSERTIONS = [
  {
    selector: "TSAsExpression:not([typeAnnotation.typeName.name='const'])",
    message: 'Type assertions must be replaced with validation and narrowing.',
  },
  {
    selector: 'TSTypeAssertion',
    message: 'Type assertions must be replaced with validation and narrowing.',
  },
];

// Whole-file regeneration (plan §12: rejected as the steady state; §11.9: gone
// for existing .astro files). An existing file changes only by splices, so the
// printers may be imported or called only where a file is printed that does not
// exist yet, or where an edit prints just what it adds. Importing the name is
// what is banned, so an alias cannot slip past.
const WHOLE_FILE_REGENERATION_MESSAGE =
  'Whole-file regeneration is confined to the printer boundaries (plan §11.9); ' + 'an existing file changes only through intents and splices.';
const NO_ASTRO_PRINTING = [
  {
    selector: 'ImportSpecifier[imported.name=/^serialize(Page|Nodes)$/]',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.name=/^serialize(Page|Nodes)$/]',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
  {
    selector: 'ImportDeclaration[source.value=/astroParser(\\.js)?$/] > ImportNamespaceSpecifier',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
];
const NO_MARKDOWN_PRINTING = [
  {
    selector: 'ImportSpecifier[imported.name=/^serializeMarkdownPage$/]',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.name=/^serializeMarkdownPage$/]',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
  {
    selector: 'ImportDeclaration[source.value=/markdownParser(\\.js)?$/] > ImportNamespaceSpecifier',
    message: WHOLE_FILE_REGENERATION_MESSAGE,
  },
];
const NO_WHOLE_FILE_REGENERATION = [...NO_ASTRO_PRINTING, ...NO_MARKDOWN_PRINTING];
// Where the .astro printers may run: their definitions; new files (a component
// made from a piece of a page, a new page); the nodes and the frontmatter block
// an edit adds, printed alone (editRequests.ts); and Markdown's HTML blocks.
const ASTRO_PRINTER_BOUNDARY = ['electron/parse/astroParser.ts', 'electron/documents/componentFile.ts', 'electron/documents/editRequests.ts'];
// Markdown's parser module holds the page printer — the round-trip oracle the
// tests hold it to, never a write path (step 10: a Markdown page reaches disk
// only as splices) — and prints its HTML blocks with the .astro printer.
const PRINTER_BOUNDARY = ['electron/parse/markdownParser.ts'];

// Determinism is structural (plan §10): the simulator and the engine contracts
// run on no clock, no timer, no promise and no OS. A real timer sneaking in is
// a failed gate, not a flaky test.
const NO_ASYNC = [
  { selector: 'AwaitExpression', message: 'Deterministic code has no async steps (plan §10).' },
  {
    selector: ':function[async=true]',
    message: 'Deterministic code has no async steps (plan §10).',
  },
  {
    selector: "Identifier[name='Promise']",
    message: 'Deterministic code has no promises (plan §10).',
  },
];
const DETERMINISM_RULES: Rules = {
  'no-restricted-globals': [
    'error',
    ...[
      'setTimeout',
      'setInterval',
      'setImmediate',
      'clearTimeout',
      'clearInterval',
      'clearImmediate',
      'queueMicrotask',
      'Date',
      'performance',
      'process',
      'fetch',
    ].map((name) => ({
      name,
      message: `${name} is nondeterministic; the scheduler owns time (plan §10).`,
    })),
  ],
  'no-restricted-properties': [
    'error',
    { object: 'Math', property: 'random', message: 'Use the seeded Prng (plan §10).' },
    { object: 'crypto', property: 'randomUUID', message: 'Use the seeded Prng (plan §10).' },
    { object: 'crypto', property: 'getRandomValues', message: 'Use the seeded Prng (plan §10).' },
  ],
  'no-restricted-imports': [
    'error',
    {
      paths: [
        'fs',
        'node:fs',
        'node:fs/promises',
        'timers',
        'node:timers',
        'node:timers/promises',
        'node:child_process',
        'node:worker_threads',
        'node:perf_hooks',
        'node:os',
        'node:net',
        'node:http',
        'node:https',
      ].map((name) => ({
        name,
        message: 'Deterministic code does no I/O; fake it behind an interface (plan §10).',
      })),
    },
  ],
};
// Pure engine contracts, fenced like the simulator: they will run inside it.
const ENGINE_CONTRACTS = [
  'shared/page/capability.ts',
  'shared/engine/codePatch.ts',
  'shared/engine/diff.ts',
  'shared/engine/documentActor.ts',
  'shared/engine/intent.ts',
  'shared/engine/mapSpan.ts',
  'shared/engine/inlineStyle.ts',
  'shared/engine/loopScope.ts',
  'shared/engine/markdownLayout.ts',
  'shared/engine/planMarkdown.ts',
  'shared/engine/planner.ts',
  'shared/engine/planSupport.ts',
  'shared/engine/planText.ts',
  'shared/engine/planTree.ts',
  'shared/engine/rebase.ts',
  'shared/page/ref.ts',
  'shared/page/snapshot.ts',
  'shared/page/sourceProjection.ts',
  'shared/core/span.ts',
  'shared/engine/splice.ts',
];

// The renderer's layers (docs/codebase.md, "Directory map"), lowest first: a
// module imports only the layers below its own. A feature imports another
// feature only along an edge listed here, by file, never through a barrel —
// a barrel would pull eager stylesheets and lazy panels into its importers.
const SOURCE_LAYERS = {
  repository: ROOT,
  root: 'src',
  layers: ['lib', 'ipc', 'editor', 'ui', 'features', 'app'],
  featureLayer: 'features',
  featureEdges: {
    // Property defaults and options are edited with the props panel's fields.
    componentProperties: ['features/props/ListField', 'features/props/arrayValue', 'features/props/propBindings'],
    // CMS fields are the component props panel's fields, so both read and work alike.
    cms: [
      'features/props/PropField',
      'features/props/PropTip',
      'features/props/propValuePolicy',
      // A color value is chosen with the style panel's swatch and picker.
      'features/style/components/ColorSwatch',
    ],
    // The history panel draws commits with git's file and branch widgets.
    history: ['features/git/BranchActions', 'features/git/FileBrowser', 'features/git/FileStatus'],
    // The column guide's menu is built from the style panel's controls.
    preview: [
      'features/style/LayerPopover',
      'features/style/SizeKit',
      'features/style/VariableConnect',
      'features/style/components/ColorSwatch',
      'features/style/components/DragSlider',
      'features/style/components/FieldLabel',
      'features/style/components/Select',
      'features/style/components/useScrub',
    ],
    // A variable's value is edited with the style panel's value editors.
    variables: [
      'features/style/CustomValueEditor',
      'features/style/EasingEditor',
      'features/style/VariableConnect',
      'features/style/components/ColorSwatch',
      'features/style/model/host',
      'features/style/model/transition',
      'features/style/utilities',
    ],
  },
  outside: ['shared'],
};

// The main process's areas (docs/codebase.md, "Directory map"): each folder
// imports only the areas listed for it, so the write path cannot come to
// depend on what is built on it. lib is the floor. The three folders that do
// not run in the main process import nothing of main's but what they run:
// the preview server only the parser (it is unpacked from the asar, and its
// closure stays small), the preview client and the preload nothing at all.
const ELECTRON_AREAS = {
  repository: ROOT,
  root: 'electron',
  outside: ['shared'],
  // The desktop shell's side of the server (desktop/README.md, "What the server must do"): plain modules with nothing
  // of the repository behind them, which the server's entry and its window compile in. Named file by file, so the
  // services themselves never come to depend on the shell.
  outsideEdges: {
    serve: [
      'desktop/bridge/appFolder',
      'desktop/bridge/instanceRecord',
      'desktop/bridge/launchProtocol',
      'desktop/bridge/operatingSystem',
      'desktop/bridge/processes',
      'desktop/bridge/serverAllocator',
      'desktop/bridge/settingsFile',
      'desktop/update/updates',
    ],
    'app/shellUpdates': ['desktop/bridge/appFolder', 'desktop/update/updates'],
    'host/node/utilityFork': ['desktop/bridge/serverAllocator'],
    'host/shellWindow': ['desktop/bridge/shellSession'],
  },
  areas: {
    main: ['*'],
    // The headless server's entry (serve.ts): like main, it composes every area.
    serve: ['*'],
    // The platform as the services see it (host/platformHost.ts, host/channelRegistry.ts) and what fulfils it for
    // Electron and for plain Node. A floor: it reaches no other area, so every area below may name its types.
    host: [],
    // The services: everything main.ts wired before the thin-client split (core/appServices.ts). Like main, they
    // reach every area; only an entry (main.ts, serve.ts) reaches them.
    core: ['*'],
    lib: ['host'],
    parse: ['lib'],
    documents: ['lib', 'parse'],
    content: ['lib', 'documents'],
    project: ['lib', 'documents', 'host'],
    git: ['lib', 'documents'],
    terminal: ['lib', 'host'],
    properties: ['lib', 'parse', 'documents', 'content'],
    preview: ['lib', 'git'],
    app: ['lib', 'content', 'host'],
    // The IPC handler modules main.ts registers, and the helpers only they use:
    // they reach what main.ts itself reaches, so a handler moves out unchanged.
    handlers: ['lib', 'parse', 'documents', 'content', 'project', 'git', 'properties', 'preview', 'app', 'previewServer', 'host'],
    previewServer: ['parse'],
    // The server's HTTP side: the page's socket, the routes that stand in for Electron's custom schemes, the preview
    // proxy. It answers with what the handler modules already serve, and is handed the services by serve.ts.
    http: ['lib', 'host', 'app', 'handlers', 'previewServer'],
    previewClient: [],
    preload: [],
  },
};

// The contract layer's areas (docs/codebase.md, "Directory map"): core is the
// floor; the page model and the property contracts sit on it, the edit engine
// on the page model, and the IPC contract may name any of them. shared/
// reaches nothing outside itself: main and the renderer both depend on it.
const SHARED_AREAS = {
  repository: ROOT,
  root: 'shared',
  outside: [],
  areas: {
    core: [],
    page: ['core'],
    properties: ['core'],
    engine: ['core', 'page'],
    ipc: ['core', 'page', 'engine', 'properties'],
    // Drawing a document as a picture, from inside it: run by the page and by the canvas's frame script, never by Node.
    drawing: [],
  },
};

// The rule set typescript-eslint publishes as `recommended`, which this policy was built on: named one
// by one, since Oxlint has no preset of that name.
const TYPESCRIPT_RECOMMENDED = {
  'typescript/no-array-constructor': 'error',
  'typescript/no-duplicate-enum-values': 'error',
  'typescript/no-empty-object-type': 'error',
  'typescript/no-extra-non-null-assertion': 'error',
  'typescript/no-misused-new': 'error',
  'typescript/no-namespace': 'error',
  'typescript/no-non-null-asserted-optional-chain': 'error',
  'typescript/no-require-imports': 'error',
  'typescript/no-this-alias': 'error',
  'typescript/no-unnecessary-type-constraint': 'error',
  'typescript/no-unsafe-declaration-merging': 'error',
  'typescript/no-unsafe-function-type': 'error',
  'typescript/no-unused-expressions': 'error',
  'typescript/no-wrapper-object-types': 'error',
  'typescript/prefer-as-const': 'error',
  'typescript/prefer-namespace-keyword': 'error',
  'typescript/triple-slash-reference': 'error',
} as const;

// Oxlint reads every pattern below from the folder of vite.config.mts, the repository root.
const TYPESCRIPT_FILES = ['**/*.{ts,tsx,mts}'];

export const lintConfig: LintConfig = {
  plugins: ['typescript', 'react'],
  jsPlugins: [{ name: 'webstudio', specifier: path.join(ROOT, 'scripts/eslintPlugin/index.mts') }],
  categories: { correctness: 'off' },
  options: {
    // The rules that need types. `typeCheck` stays off: tsc checks every build target under its own
    // config (scripts/policy/checks.mts), which one program over the tree cannot stand in for.
    typeAware: true,
    reportUnusedDisableDirectives: 'error',
  },
  // Plus what this clone's own exclude lists hide from git (a local notes folder), which would be
  // linted and fail for a contributor (issue #78).
  ignorePatterns: [
    'studio/**',
    'node_modules/**',
    'dist/**',
    'release/**',
    'coverage/**',
    '**/generated/**',
    // Byte-exact inputs, not code this repository runs.
    'test/fixtures/**',
    'test/corpus/**',
    ...lintIgnoresFor(localExcludedPaths(ROOT)),
  ],
  overrides: [
    {
      // The JavaScript left in the tree: a build hook or two (test/ holds none
      // since 2026-12-24). No types, so only the syntax rules apply.
      files: ['scripts/**/*.js'],
      rules: { curly: ['error', 'all'], ...WEBSTUDIO_SYNTAX_RULES },
    },
    {
      files: TYPESCRIPT_FILES,
      rules: {
        ...TYPESCRIPT_RECOMMENDED,
        ...WEBSTUDIO_TYPESCRIPT_RULES,
        // AGENTS.md non-negotiables.
        // The migration ratchet is zero, so unchecked files cannot re-enter the
        // tree; a type test's expected error must say what it proves.
        'typescript/ban-ts-comment': ['error', { 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description' }],
        'typescript/no-explicit-any': 'error',
        // Reached zero in the alignment pass; AGENTS.md forbids `x!` outright.
        'typescript/no-non-null-assertion': 'error',
        'webstudio/no-restricted-syntax': ['error', ...NO_ASSERTIONS, ...NO_WHOLE_FILE_REGENERATION],
        'typescript/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
        curly: ['error', 'all'],
        // Effect dependencies are correctness: a stale closure is a real bug.
        'react/exhaustive-deps': 'error',
        'react/rules-of-hooks': 'error',
        // Type-aware safety. Error — the compiler-adjacent bug class.
        'typescript/no-unsafe-argument': 'error',
        'typescript/no-unsafe-assignment': 'error',
        'typescript/no-unsafe-member-access': 'error',
        'typescript/no-unsafe-call': 'error',
        'typescript/no-unsafe-return': 'error',
        'typescript/switch-exhaustiveness-check': 'error',
        'typescript/prefer-readonly': 'error',
        // §3: all errors are handled. A promise nobody awaits drops its
        // rejection; `void` is the explicit, reviewable way to say "detached".
        'typescript/no-floating-promises': 'error',
        'typescript/no-misused-promises': 'error',
        'typescript/only-throw-error': 'error',
        'typescript/use-unknown-in-catch-callback-variable': 'error',
        eqeqeq: ['error', 'always'],
        // §7: construct and return, never mutate a parameter. DOM elements,
        // React refs, canvas 2D contexts, and style declarations are mutable by
        // platform design; a function that takes one exists to change it. The
        // names are narrow on purpose: any other in-place write states its reason
        // in a disable, so a rename cannot opt out of the rule.
        'no-param-reassign': [
          'error',
          {
            props: true,
            ignorePropertyModificationsForRegex: ['[eE]lement$', '[rR]ef$', '^(?:canvas|drawing)?[cC]ontext$', '^style$'],
          },
        ],
      },
    },
    {
      // The Result constructor pair is the canonical `ok`/`err` of AGENTS.md §3;
      // `err` means exactly that and nothing else anywhere in the tree.
      files: ['shared/core/result.ts'],
      rules: { 'webstudio/naming': ['error', { ...NAMING, allowedNames: ['err'] }] },
    },
    {
      // shared/ is the validated-constructor layer (AGENTS.md §2): assertions
      // are permitted here immediately after validation. Everywhere else the
      // rule stands at error.
      files: ['shared/**/*.{ts,tsx}'],
      rules: {
        'webstudio/no-restricted-syntax': ['error', ...NO_WHOLE_FILE_REGENERATION],
      },
    },
    {
      // AGENTS.md "Dropdowns": the renderer chooses from lists with src/ui/Dropdown.tsx,
      // never a native <select>. Studio's config (studio/eslint.config.ts) holds
      // studio/src and the demo to the same rule.
      files: ['src/**/*.{ts,tsx}'],
      rules: { 'webstudio/source-layers': ['error', SOURCE_LAYERS], 'webstudio/no-native-select': 'error', 'webstudio/no-native-title': 'error' },
    },
    {
      files: ['electron/**/*.ts'],
      rules: { 'webstudio/source-layers': ['error', ELECTRON_AREAS] },
    },
    {
      // AGENTS.md rule 11: no fixed cap on user content in the folders that read, walk and write it. The allowlist
      // names each outside-world limit that stays, with its reason.
      files: [
        'shared/page/**/*.{ts,tsx}',
        'shared/properties/**/*.{ts,tsx}',
        'electron/parse/**/*.ts',
        'electron/properties/**/*.ts',
        'electron/previewServer/**/*.ts',
        'src/**/*.{ts,tsx}',
      ],
      rules: { 'webstudio/no-fixed-user-content-cap': ['error', USER_CONTENT_CAP_ALLOWLIST] },
    },
    {
      files: ['shared/**/*.ts'],
      rules: { 'webstudio/source-layers': ['error', SHARED_AREAS] },
    },
    {
      // These adapters validate values from PostCSS, DOM storage, and the host
      // bridge before constructing trusted application values. AGENTS.md §2
      // permits assertions inside validated constructors and type guards.
      files: [
        'src/features/style/model/css.ts',
        'src/features/style/model/cssRegions.ts',
        'src/features/style/model/host.ts',
        'src/features/style/model/webflow.ts',
      ],
      rules: {
        'webstudio/no-restricted-syntax': ['error', ...NO_WHOLE_FILE_REGENERATION],
      },
    },
    {
      // These entrypoints compile to CommonJS because Electron Builder loads its
      // afterPack hook with require. Import assignments also keep direct Node
      // execution in CommonJS so __dirname and require.main have one meaning.
      files: ['scripts/**/*.{ts,tsx}'],
      rules: {
        'typescript/no-require-imports': 'off',
      },
    },
    {
      files: ASTRO_PRINTER_BOUNDARY,
      rules: {
        'webstudio/no-restricted-syntax': ['error', ...NO_ASSERTIONS, ...NO_MARKDOWN_PRINTING],
      },
    },
    {
      // Both printers, and the tests that pin their round trips.
      files: [...PRINTER_BOUNDARY, 'test/**/*.ts'],
      rules: {
        'webstudio/no-restricted-syntax': ['error', ...NO_ASSERTIONS],
      },
    },
    {
      files: ENGINE_CONTRACTS,
      rules: {
        ...DETERMINISM_RULES,
        'webstudio/no-restricted-syntax': ['error', ...NO_WHOLE_FILE_REGENERATION, ...NO_ASYNC],
      },
    },
    {
      // The simulator core. Its entry points — the *.test.ts suites and the
      // *.bench.ts spike measurement — and the *.entry.ts modules only they import
      // load fixtures from disk, read the environment and (the bench) the clock,
      // then hand plain values in.
      files: ['test/simulator/**/*.ts'],
      excludeFiles: ['test/simulator/**/*.test.ts', 'test/simulator/**/*.bench.ts', 'test/simulator/**/*.entry.ts'],
      rules: {
        ...DETERMINISM_RULES,
        'webstudio/no-restricted-syntax': ['error', ...NO_ASSERTIONS, ...NO_WHOLE_FILE_REGENERATION, ...NO_ASYNC],
      },
    },
  ],
};
