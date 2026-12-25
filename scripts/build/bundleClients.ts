// The runtime scripts that cannot load modules, each bundled into the one
// file the app ships. The preload runs sandboxed, where `require` reaches only
// `electron`; the morph client reaches the canvas as one virtual module's text
// (electron/handlers/devServers.ts), where a relative import has no folder to
// resolve against; the frame script is written into a framed document by the
// server's preview proxy (electron/http/previewProxy.ts), where there is no
// module to import at all. Their sources are modules all the same; this joins
// them. The frame script is the preload's frame half as its own program, so the
// `preload` build makes both from the one type-checked source tree.
//
//   node dist/scripts/build/bundleClients.js <preload|morph>
//
// tsc type-checks both (each under its own tsconfig, with --noEmit); this only
// emits. Every option is stated rather than left to esbuild's defaults, and the
// output is checked before the build counts as done: a bundle that would not
// load fails here, not in the canvas.
import esbuild = require('esbuild');
import fileSystem = require('node:fs');
import path = require('node:path');
import { repositoryRoot } from '../lib/repoRoot';

const CLIENTS = ['preload', 'morph'] as const;
type Client = (typeof CLIENTS)[number];

interface ClientBuild {
  readonly entry: string;
  readonly outfile: string;
  readonly format: 'cjs' | 'esm' | 'iife';
  readonly external: readonly string[];
  /**
   * Whether every page the script runs in keeps its source for as long as it lives. A browser holds it in one byte per
   * character while every character is ASCII and in two once one is not, comments included: such a script is written
   * in ASCII, without comments or indentation.
   */
  readonly heldInPages?: true;
  /** What is wrong with the bundle's text; empty when it can ship. */
  readonly problems: (text: string) => readonly string[];
}

const BUILDS: Readonly<Record<Client, readonly ClientBuild[]>> = {
  preload: [
    {
      entry: 'electron/preload/preload.ts',
      outfile: 'dist/electron/preload/preload.js',
      format: 'cjs',
      external: ['electron'],
      problems: preloadProblems,
    },
    {
      entry: 'electron/preload/frameScript.ts',
      outfile: 'dist/electron/preload/frameScript.js',
      format: 'iife',
      external: [],
      heldInPages: true,
      problems: frameScriptProblems,
    },
    {
      entry: 'electron/preload/appFrameScript.ts',
      outfile: 'dist/electron/preload/appFrameScript.js',
      format: 'iife',
      external: [],
      heldInPages: true,
      problems: frameScriptProblems,
    },
  ],
  morph: [
    {
      entry: 'electron/previewClient/morphClient.ts',
      outfile: 'dist/electron/previewClient/morphClient.js',
      format: 'esm',
      external: [],
      problems: morphProblems,
    },
  ],
};

// Written between <script> and </script> in somebody's page: it can require nothing, and no text in it may end the
// element early (esbuild writes `<\/script` inside strings; this holds it to that).
function frameScriptProblems(text: string): readonly string[] {
  const problems: string[] = [];
  if (/\brequire\(\s*["'][^"']+["']\s*\)/.test(text)) {
    problems.push('the frame script requires a module, and a page has none to give');
  }
  if (/<\/script/i.test(text)) {
    problems.push('the frame script holds the text that ends a script element');
  }
  if (/[^\0-~]/.test(text)) {
    problems.push('the frame script is not ASCII, so a page would keep it at two bytes a character');
  }
  return problems;
}

// The sandbox's require answers only for electron; anything else throws as the
// preload loads, in every frame.
function preloadProblems(text: string): readonly string[] {
  const required = [...text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
  const problems: string[] = [];
  if (required.length === 0) {
    problems.push('the preload requires nothing, so it cannot reach electron');
  }
  for (const name of required) {
    if (name !== 'electron') {
      problems.push(`the sandboxed preload requires ${String(name)}`);
    }
  }
  return problems;
}

// One module's text with nothing to import; the limits it reads are prepended
// by main as a constant it must not define itself; and it listens on Vite's
// HMR channel, which only a literal import.meta.hot reaches.
function morphProblems(text: string): readonly string[] {
  const problems: string[] = [];
  if (/^\s*import[\s{*'"]/m.test(text)) {
    problems.push('the morph client imports a module, which its virtual module cannot resolve');
  }
  if (/\bAVB_PREVIEW_LIMITS\s*=/.test(text)) {
    problems.push('the morph client defines AVB_PREVIEW_LIMITS, which main prepends');
  }
  if (!text.includes('import.meta.hot')) {
    problems.push('the morph client no longer listens on import.meta.hot');
  }
  return problems;
}

function bundle(client: Client): void {
  for (const build of BUILDS[client]) {
    bundleOne(build);
  }
}

function bundleOne(build: ClientBuild): void {
  const root = repositoryRoot();
  const outfile = path.resolve(root, build.outfile);
  esbuild.buildSync({
    entryPoints: [path.resolve(root, build.entry)],
    outfile,
    bundle: true,
    format: build.format,
    platform: 'browser',
    target: 'es2022',
    external: [...build.external],
    // Readable output: names stay, nothing is minified, and no source map is
    // written. Comments go, because nothing reads them in the shipped file.
    minify: false,
    keepNames: false,
    sourcemap: false,
    legalComments: 'none',
    treeShaking: true,
    ...(build.heldInPages === true ? { charset: 'ascii' as const, minifyWhitespace: true } : { charset: 'utf8' as const }),
    write: true,
    logLevel: 'warning',
  });
  const problems = build.problems(fileSystem.readFileSync(outfile, 'utf8'));
  if (problems.length > 0) {
    throw new Error(`${build.outfile} cannot ship:\n  ${problems.join('\n  ')}`);
  }
}

function clientOf(argument: string | undefined): Client {
  const client = CLIENTS.find((name) => name === argument);
  if (client === undefined) {
    throw new Error(`usage: bundleClients <${CLIENTS.join('|')}>; got ${String(argument)}`);
  }
  return client;
}

try {
  bundle(clientOf(process.argv[2]));
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
