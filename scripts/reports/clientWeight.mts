// What the interface makes the browser evaluate, from the bundler's own record of the build:
//
//   node scripts/reports/clientWeight.mts [--top <count>] [--also <source file>]…
//
//   (a) on the start screen, before anybody opens anything;
//   (b) after opening a project, before any panel is used.
//
// Why evaluated bytes: a web process pays for JavaScript three times (the source text it keeps, the bytecode, and the
// objects its top level builds), all of it whether or not a line is ever used. The system webview's budget
// (docs/plans/thin-client.md) leaves no room for code a screen does not show, and a static import added in an
// innocent place can pull megabytes in without anybody noticing. This names them and fails when (a) is over budget.
//
// How: the renderer is built in memory with the shipped configuration. A screen evaluates its root module's chunk and
// every chunk reached from it by static imports; a dynamic import counts only when the screen is known to make it,
// which the lists below say. scripts/reports/clientMemory.mts opens the built page in a browser and holds these
// lists to the scripts the page really fetched. Bytes are the chunks' own, minified, uncompressed, UTF-8. A module's
// share is an estimate: the bundler records each module's size before minifying, so a chunk's bytes are divided
// among its modules in that proportion.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'vite-plus';
import { assert } from '../policy/assert.mts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The page's one entry (index.html names it). */
const ENTRY = 'index.html';

/** Chunks the start screen fetches by itself, with nobody asking. */
const START_SCREEN_IMPORTS: readonly string[] = ['src/app/shell/ProjectWindow.tsx', 'src/app/settings/Settings.tsx'];

/** Chunks a window with a project open fetches before any panel is used. */
const PROJECT_OPEN_IMPORTS: readonly string[] = ['src/app/shell/ProjectWindow.tsx'];

/**
 * The most the start screen may evaluate. Today's own weight, rounded up: this commit only measures, and the ones after
 * it bring the number down with the code.
 */
const START_SCREEN_BYTES_MAX = 8_300_000;

interface BuiltModule {
  /** Repository-relative, or the package path for a dependency. */
  readonly id: string;
  readonly bytesBeforeMinify: number;
}

interface BuiltChunk {
  readonly fileName: string;
  readonly bytes: number;
  readonly isAscii: boolean;
  readonly imports: readonly string[];
  readonly modules: readonly BuiltModule[];
}

/** One module as an anchor: the chunk that holds `source`, or undefined when the build has no such module. */
function chunkOf(chunks: readonly BuiltChunk[], source: string): BuiltChunk | undefined {
  return chunks.find((chunk) => chunk.modules.some((module) => module.id === source));
}

/** The chunks evaluated when `sources` are: theirs, and every chunk those import statically. Ends: a chunk is visited once. */
function evaluatedChunks(chunks: readonly BuiltChunk[], sources: readonly string[]): readonly BuiltChunk[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const reached = new Set<BuiltChunk>();
  const waiting = sources.map((source) => {
    const chunk = chunkOf(chunks, source);
    assert(chunk !== undefined, `clientWeight: the build holds ${source} (a renamed file must be renamed here too)`);
    return chunk;
  });
  for (let chunk = waiting.pop(); chunk !== undefined; chunk = waiting.pop()) {
    if (!reached.has(chunk)) {
      reached.add(chunk);
      for (const name of chunk.imports) {
        const imported = byName.get(name);
        assert(imported !== undefined, `clientWeight: ${chunk.fileName} imports ${name}, which the build holds`);
        waiting.push(imported);
      }
    }
  }
  return [...reached].sort((left, right) => right.bytes - left.bytes);
}

function sourceId(id: string): string {
  const clean = id.replace(/^\0/, '').split('?')[0] ?? id;
  const packages = clean.lastIndexOf('node_modules/');
  if (packages >= 0) {
    return clean.slice(packages);
  }
  return path.isAbsolute(clean) ? path.relative(ROOT, clean).split(path.sep).join('/') : clean;
}

const ASCII_ONLY = /^[\u0000-\u007F]*$/;

async function buildChunks(): Promise<readonly BuiltChunk[]> {
  const built = await build({ root: ROOT, logLevel: 'silent', build: { write: false } });
  assert('output' in built, 'clientWeight: one build gives one output');
  return built.output.flatMap((file) =>
    file.type === 'chunk'
      ? [
          {
            fileName: file.fileName,
            bytes: Buffer.byteLength(file.code),
            isAscii: ASCII_ONLY.test(file.code),
            imports: file.imports,
            modules: Object.entries(file.modules).map(([id, module]) => ({ id: sourceId(id), bytesBeforeMinify: module.renderedLength })),
          },
        ]
      : [],
  );
}

/** Each module's estimated share of its chunk's minified bytes, heaviest first. */
function moduleShares(chunks: readonly BuiltChunk[]): readonly { readonly id: string; readonly bytes: number }[] {
  return chunks
    .flatMap((chunk) => {
      const total = chunk.modules.reduce((sum, module) => sum + module.bytesBeforeMinify, 0);
      return total === 0 ? [] : chunk.modules.map((module) => ({ id: module.id, bytes: (module.bytesBeforeMinify / total) * chunk.bytes }));
    })
    .sort((left, right) => right.bytes - left.bytes);
}

/** `src/features/preview`, `shared/properties/i18n`, `node_modules/postcss`: what a person would call one part. */
function partOf(id: string): string {
  const segments = id.split('/');
  if (segments[0] === 'node_modules') {
    return segments.slice(0, segments[1]?.startsWith('@') === true ? 3 : 2).join('/');
  }
  return segments.slice(0, Math.min(3, segments.length - 1)).join('/') || id;
}

function kilobytes(bytes: number): string {
  return `${Math.round(bytes / 1000).toLocaleString('en')} KB`;
}

function report(title: string, chunks: readonly BuiltChunk[], top: number): number {
  const total = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  const shares = moduleShares(chunks);
  const parts = new Map<string, number>();
  for (const share of shares) {
    parts.set(partOf(share.id), (parts.get(partOf(share.id)) ?? 0) + share.bytes);
  }
  const lines = [
    `${title}: ${kilobytes(total)} in ${chunks.length} chunks`,
    ...chunks.slice(0, top).map((chunk) => `  chunk  ${kilobytes(chunk.bytes).padStart(9)}  ${chunk.fileName}${chunk.isAscii ? '' : '  (not ASCII)'}`),
    ...[...parts]
      .sort((left, right) => right[1] - left[1])
      .slice(0, top)
      .map(([part, bytes]) => `  part   ${kilobytes(bytes).padStart(9)}  ${part}`),
    ...shares.slice(0, top).map((share) => `  module ${kilobytes(share.bytes).padStart(9)}  ${share.id}`),
  ];
  process.stdout.write(`${lines.join('\n')}\n\n`);
  return total;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { top: { type: 'string', default: '15' }, also: { type: 'string', multiple: true, default: [] } } });
  const top = Number.parseInt(values.top, 10);
  assert(Number.isSafeInteger(top), 'clientWeight: --top is a whole number');
  assert(top > 0, 'clientWeight: --top is at least one');
  const chunks = await buildChunks();
  const startBytes = report('(a) start screen', evaluatedChunks(chunks, [ENTRY, ...START_SCREEN_IMPORTS, ...values.also]), top);
  report('(b) project open', evaluatedChunks(chunks, [ENTRY, ...START_SCREEN_IMPORTS, ...PROJECT_OPEN_IMPORTS, ...values.also]), top);
  if (startBytes > START_SCREEN_BYTES_MAX) {
    process.stderr.write(
      `The start screen evaluates ${kilobytes(startBytes)}, over its budget of ${kilobytes(START_SCREEN_BYTES_MAX)}. The lists above name what is in it: ` +
        `load what the start screen does not show when it is first shown (docs/startup.md).\n`,
    );
    process.exitCode = 1;
  }
}

await main();
