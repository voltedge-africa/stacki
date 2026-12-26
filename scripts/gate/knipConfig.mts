// What knip (the unused-files and unused-exports analyser) treats as the program, for the gate's dead-code check
// (scripts/gate/deadCode.ts, `bun run check:dead-code`, which passes `--config scripts/gate/knipConfig.mts`). Knip
// follows imports from the entries below; a file no entry reaches is reported as unused, and the check holds that list
// at zero. An export no file imports is reported as unused, and the check holds that count to a shrinking baseline.
//
// Why TypeScript and not knip.json: two things here are computed, and every entry carries its reason.
//   - The suites import compiled output through the package import `#dist/<root>/x.js` (package.json `imports`), which
//     knip resolves into the git-ignored dist/ and so never counts as a use of `<root>/x.ts`. The compilers below
//     rewrite that specifier to the source's relative path before knip parses the file; nothing on disk changes.
//   - Studio (studio/) is a separate npm package and is not analysed (see `ignore`), but it vendors Desktop
//     sources (studio/scripts/shared-source.json) and imports them as `vendor/webstudio/<path>`. Studio's import
//     statements of those files are replayed, specifier rewritten, at the end of this file's text as knip reads it
//     (this file is an entry: scripts/**), so exactly the names Studio imports count as used. A file Studio names in
//     any other way (a namespace import, a dynamic import, a path it reads) is an entry outright.
//
// This file lives in scripts/gate/ so the scripts' type program checks it (scripts/tsconfig.json); knip reads every
// pattern below from the repository root, its working directory.
//
// Adding an entry: a file loaded by a path string, a spawn, a fork, a worker or an esbuild entry string is invisible
// to knip. Add it to `entry` with a comment that names the line which loads it. A file that nothing loads is deleted,
// not listed.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { KnipConfig } from 'knip';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CONFIG_FILE = path.join(import.meta.dirname, 'knipConfig.mts');

/** A specifier for `target` (repository-relative) written from the folder of `file` (absolute). */
function relativeSpecifier(file: string, target: string): string {
  const relative = path.relative(path.dirname(file), path.join(ROOT, target)).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

// The roots `#dist/` compiles from (the tsconfig projects that emit into dist/).
const DIST_IMPORT = /#dist\/((?:electron|shared|scripts)\/[^'"`\s]+?)\.js\b/g;

/** One source file's text with each `#dist/<root>/x.js` specifier rewritten to the relative path of `<root>/x.js`,
 * which knip resolves to `<root>/x.ts` as it does any relative import. */
function sourceDistImports(text: string, file: string): string {
  return text.replace(DIST_IMPORT, (_match: string, rest: string) => `${relativeSpecifier(file, rest)}.js`);
}

const SOURCE_EXTENSIONS = ['', '.ts', '.tsx', '.mts', '/index.ts', '/index.tsx'] as const;
const VENDOR_MENTION = /vendor\/webstudio\/([A-Za-z0-9_./-]+)/g;
// A static import or re-export with a named or default clause (`import { a, type B } from '…/vendor/webstudio/x'`). The
// clause holds no quote, so a match never spans two statements. Namespace imports (`* as`) are left out: knip cannot
// tell which of the names a namespace reaches, so those files become entries.
const VENDOR_IMPORT = /^[ \t]*(import|export)\s+((?:type\s+)?(?!\*)[^;'"*]*?)\s+from\s+['"][^'"]*vendor\/webstudio\/([A-Za-z0-9_./-]+)['"]/gm;

/** The Desktop source file a `vendor/webstudio/<path>` mention names, or undefined when it names no source file. */
function vendoredSource(mention: string): string | undefined {
  const specifier = mention.replace(/\.js$/, '');
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${specifier}${extension}`;
    if (/\.(?:ts|tsx|mts)$/.test(candidate) && fs.existsSync(path.join(ROOT, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

interface StudioUses {
  /** Studio's import statements of Desktop files, rewritten to import the sources from this file. */
  readonly statements: readonly string[];
  /** Desktop files Studio names other than by such a statement. */
  readonly entries: readonly string[];
}

/** What Studio's tracked code uses of Desktop's sources. Bounded by the tracked files git lists. */
function studioUses(): StudioUses {
  const listed = childProcess.execFileSync('git', ['ls-files', '-z', '--', 'studio'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const statements: string[] = [];
  const imported = new Set<string>();
  const mentioned = new Set<string>();
  for (const file of listed.split('\0')) {
    // The inventory lists every vendored file, used or not; it is the copy list, not a use.
    if (!/\.(?:ts|tsx|mts|js|json)$/.test(file) || file === 'studio/scripts/shared-source.json') {
      continue;
    }
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const match of text.matchAll(VENDOR_IMPORT)) {
      const source = vendoredSource(match[3] ?? '');
      if (source !== undefined) {
        imported.add(source);
        statements.push(`${match[1] ?? 'import'} ${match[2] ?? ''} from '${relativeSpecifier(CONFIG_FILE, source)}';`);
      }
    }
    for (const match of text.matchAll(VENDOR_MENTION)) {
      const source = vendoredSource(match[1] ?? '');
      if (source !== undefined) {
        mentioned.add(source);
      }
    }
  }
  // A file Studio imports by statement counts by those statements' names; any other file it names is an entry.
  const entries = [...mentioned].filter((source) => !imported.has(source)).sort();
  return { statements, entries };
}

const STUDIO = studioUses();

/** This file's text as knip reads it: its own, then Studio's imports of Desktop sources. */
function configWithStudioImports(text: string, file: string): string {
  const own = sourceDistImports(text, file);
  return path.resolve(file) === CONFIG_FILE ? `${own}\n${STUDIO.statements.join('\n')}\n` : own;
}

const config = {
  // Studio is its own npm package with its own dependencies, lockfile, ESLint and Prettier (AGENTS.md §17), checked
  // by its own verify. It is not analysed: package.json declares no workspaces, so knip sees one workspace, the root,
  // and studio/ lies outside the project patterns and is ignored below. Its uses of Desktop code count through studioUses().
  // The compilers below rewrite every `#dist/` import to its source, so knip would report package.json's `#dist/*`
  // import map itself as unused; it is used, by the compiled suites at run time.
  exclude: ['subpaths'],
  entry: [
    // The processes Electron starts: main, the window's preload, the canvas frame's client (bundled by
    // scripts/build/bundleClients.ts), the command-line tool (package.json `webstudio`, bundled by bundleWebstudioCli.ts).
    'electron/main.ts',
    'electron/preload/preload.ts',
    // The headless server (package.json `serve`), and the frame script its preview proxy writes into framed
    // documents (bundled with the preload by scripts/build/bundleClients.ts).
    'electron/serve.ts',
    'electron/preload/frameScript.ts',
    'electron/preload/appFrameScript.ts',
    'electron/previewClient/morphClient.ts',
    'electron/handlers/webstudioCli.ts',
    // The renderer, loaded by index.html.
    'src/main.tsx',
    // Utility processes forked by built path: projectPrettier.ts (`formatProcess.js`), codeIntel/utilityChild.ts
    // (`serviceProcess.js`), fonts/fontReader.ts READER_SCRIPT (`fontReadProcess.js`).
    'electron/lib/codeFormat/formatProcess.ts',
    'electron/lib/codeIntel/serviceProcess.ts',
    'electron/project/fonts/fontReadProcess.ts',
    // The speech recogniser's process, forked by built path: electron/serve.ts (`app/dictationRecogniserChild.js`).
    'electron/app/dictationRecogniserChild.ts',
    // Loaded into the project's Astro dev server by built path (electron/lib/runtimePaths.ts, required from the
    // generated config in electron/preview/markerConfig.ts and imageCacheConfig.ts).
    'electron/previewServer/previewMarkers.ts',
    'electron/previewServer/studioEntry.ts',
    'electron/previewServer/previewWarmup.ts',
    'electron/previewServer/previewImageCache.ts',
    // The app UI kit esbuild compiles: KIT_ENTRY, and KIT_TRANSLATE which the compile substitutes for useTranslate
    // (scripts/build/appUiKitSource.mts).
    'src/features/apps/uiKit/kitElements.tsx',
    'src/features/apps/uiKit/kitTranslate.ts',
    // The usage-count Cloudflare worker, deployed from services/usageCounts/wrangler.jsonc `main`.
    'src/services/usageCounts/worker.ts',
    // Every script: package.json, the git hooks (.githooks/), the agent hooks (.claude/, .codex/, .pi/) and the
    // workflows (.github/workflows/) run them by path, and the build scripts load each other's output by path.
    'scripts/**/*.{ts,mts}',
    '.pi/extensions/**/*.ts',
    // The desktop shell: its scripts and its launcher are run by path, and the server calls the session and the updater
    // (desktop/README.md, "What the server must do").
    'desktop/scripts/*.mts',
    'desktop/launcher/launcher.mts',
    'desktop/bridge/shellSession.ts',
    'desktop/bridge/shellBridge.ts',
    'desktop/update/updates.ts',
    // The suites, and the simulator's benches beside them, which are started with `node <file>` (their headers say so).
    'test/**/*.test.{ts,tsx,mts}',
    'test/simulator/*.bench.ts',
    // The Vitest setup file every suite loads (scripts/gate/testConfig.mts `setupFiles`).
    'test/helpers/vitestSetup.mts',
    // Preloaded into every Electron process a suite starts, through NODE_OPTIONS (scripts/gate/testConfig.mts).
    'test/helpers/hideDockPreload.mts',
    // Loaded by path inside a suite's generated entry (test/renderer/cms/sheetSourceChromium.test.ts): the bundled table host.
    'test/helpers/readOnlyTableHost.tsx',
    // The retrying screenshot helper for an Electron window, which windowsRiskScan.mts names; no suite opens one now,
    // and it goes with Electron (test/README.md, "Electron-only suites").
    'test/helpers/capturePage.mts',
    // Desktop files Studio names other than by a named or default import (studioUses()).
    ...STUDIO.entries,
  ],
  // The source roots. Agent worktrees (.claude/worktrees/, whole checkouts) and build output (dist/) fall outside
  // these patterns, and knip honours .gitignore, which lists both.
  project: [
    'desktop/**/*.{ts,mts}',
    'electron/**/*.{ts,tsx}',
    'src/**/*.{ts,tsx}',
    'shared/**/*.ts',
    'scripts/**/*.{ts,mts}',
    '.pi/extensions/**/*.ts',
    'test/**/*.{ts,tsx,mts}',
  ],
  ignore: [
    // Data, not code: the sample projects, pages and outputs the suites read. (test/corpus/ holds no file the
    // project patterns match.)
    'test/fixtures/**',
    // Studio (see above). Without this, knip still reaches Studio's suites (on 2026-12-24 its unlisted dependencies
    // went from 24 to 55, all from studio/test/) and judges their imports against Desktop's package.json.
    'studio/**',
    // Kept on purpose, used by nothing yet: the contract later stages of generated CMS sources implement
    // (its header: "Nothing here runs yet"). Delete it, or drop it from this list once a stage imports it.
    'shared/properties/cmsSources/sourceRecipes.ts',
  ],
  compilers: {
    ts: sourceDistImports,
    tsx: sourceDistImports,
    mts: configWithStudioImports,
    js: sourceDistImports,
  },
} satisfies KnipConfig;

export default config;
