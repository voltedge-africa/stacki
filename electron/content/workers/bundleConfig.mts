// Bundles a project's content config with the project's own bundler, in a process of its own.
//
// Why a process of its own: Node keeps every package.json it has looked for, found or not, for the life of the
// process (Node 24, which Electron ships, caches the misses too). The main process once required the project's
// bundler itself, so a read made while an install was half done (a package's folder there, its package.json not
// yet) left that package missing to the main process until the app quit: a terminal `npm install` and
// View › Reload never brought Content Collections back. A fresh process per bundle sees node_modules as it is now.
//
// The job comes as JSON in argv[2]; the answer is one line on stdout after SENTINEL. It is `{ kind: 'none' }` when no
// bundler is installed in the project, `{ kind: 'esbuild' | 'rolldown', inputs }` with the files that went in, or
// `{ kind: 'failed', message }` when the bundler refused the config.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SENTINEL = '<<<webstudio:content-bundle>>>';

// Where each bundler sits in a project, in the order they are tried: esbuild first, because a project that has it
// has always been read with it. Vite 7 and older bring esbuild; Vite 8 (Astro 7) brings rolldown and no esbuild.
const BUNDLER_SPECS = [
  { kind: 'esbuild', spec: 'esbuild' },
  { kind: 'esbuild', spec: 'vite/node_modules/esbuild' },
  { kind: 'rolldown', spec: 'rolldown' },
  { kind: 'rolldown', spec: 'vite/node_modules/rolldown' },
] as const;

type Build = (options: Readonly<Record<string, unknown>>) => Promise<unknown>;

interface Bundler {
  readonly kind: 'esbuild' | 'rolldown';
  readonly build: Build;
}

/** What contentConfig.ts asks for. */
interface BundleJob {
  readonly projectPath: string;
  readonly entry: string;
  readonly outfile: string;
  readonly tsconfig: string | undefined;
  readonly alias: Readonly<Record<string, string>>;
  readonly importMetaEnv: string;
  readonly banner: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function parseJob(text: string | undefined): BundleJob {
  const job: unknown = JSON.parse(text ?? '{}');
  if (!isObject(job)) {
    throw new Error('Bundle job: expected an object');
  }
  const textOf = (key: string): string => {
    const value = job[key];
    if (typeof value !== 'string') {
      throw new Error(`Bundle job ${key}: expected a string`);
    }
    return value;
  };
  const alias = job['alias'];
  if (!isObject(alias)) {
    throw new Error('Bundle job alias: expected an object');
  }
  return {
    projectPath: textOf('projectPath'),
    entry: textOf('entry'),
    outfile: textOf('outfile'),
    tsconfig: job['tsconfig'] === undefined ? undefined : textOf('tsconfig'),
    alias: Object.fromEntries(Object.entries(alias).map(([name, target]) => [name, String(target)])),
    importMetaEnv: textOf('importMetaEnv'),
    banner: textOf('banner'),
  };
}

/** The project's bundler, `{ kind, build }`, or undefined when it has neither installed. */
export function findBundler(projectPath: string): Bundler | undefined {
  const projectRequire = createRequire(path.join(projectPath, 'package.json'));
  for (const { kind, spec } of BUNDLER_SPECS) {
    let bundler: unknown;
    try {
      // Rolldown is an ES module; Node 22.12 and later require one directly.
      bundler = projectRequire(spec);
    } catch {
      continue;
    }
    const build = isObject(bundler) ? bundler['build'] : undefined;
    if (typeof build === 'function') {
      return { kind, build: (options) => Promise.resolve(Reflect.apply(build, bundler, [options])) };
    }
  }
  return undefined;
}

const toPosix = (file: string): string => file.split(path.sep).join('/');

async function bundleWithEsbuild(build: Build, job: BundleJob): Promise<readonly string[]> {
  const result = await build({
    entryPoints: [job.entry],
    outfile: job.outfile,
    bundle: true,
    write: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    absWorkingDir: job.projectPath,
    tsconfig: job.tsconfig,
    alias: job.alias,
    define: { 'import.meta.env': job.importMetaEnv },
    // One zod, resolved from the project: the schemas the config builds are the objects the introspection walks.
    external: ['astro/zod', 'astro:*'],
    banner: { js: job.banner },
    logLevel: 'silent',
    // Which files went in, so the answer can be cached until one of them changes.
    metafile: true,
    sourcemap: false,
  });
  const metafile = isObject(result) ? result['metafile'] : undefined;
  const inputs = isObject(metafile) ? metafile['inputs'] : undefined;
  return Object.keys(isObject(inputs) ? inputs : {});
}

// The same bundle through rolldown. An alias is resolved before the external check in esbuild but after it in
// rolldown, so the stubbed `astro:` modules are kept out of the external test by hand.
async function bundleWithRolldown(build: Build, job: BundleJob): Promise<readonly string[]> {
  const external = (id: string): boolean => {
    if (id in job.alias) {
      return false;
    }
    return id === 'astro/zod' || id.startsWith('astro:');
  };
  const result = await build({
    input: job.entry,
    cwd: job.projectPath,
    platform: 'node',
    ...(job.tsconfig === undefined ? {} : { tsconfig: job.tsconfig }),
    resolve: { alias: job.alias },
    external,
    logLevel: 'silent',
    transform: { target: 'node20', define: { 'import.meta.env': job.importMetaEnv } },
    write: true,
    // One file, as esbuild writes: a dynamic import in the config is inlined, not split off.
    output: { file: job.outfile, format: 'esm', banner: job.banner, sourcemap: false, codeSplitting: false },
  });
  const output = isObject(result) ? result['output'] : undefined;
  const chunks: readonly unknown[] = Array.isArray(output) ? output : [];
  if (chunks.length === 0) {
    throw new Error('rolldown wrote no chunk');
  }
  // Rolldown names its own runtime with a leading NUL; that is no file.
  return chunks
    .flatMap((chunk): readonly unknown[] => (isObject(chunk) && Array.isArray(chunk['moduleIds']) ? chunk['moduleIds'] : []))
    .filter((id) => typeof id === 'string')
    .filter((id) => !id.startsWith('\0'))
    .map((id) => toPosix(path.relative(job.projectPath, id)));
}

async function main(): Promise<void> {
  const send = (value: unknown): boolean => process.stdout.write(SENTINEL + JSON.stringify(value) + '\n');
  const job = parseJob(process.argv[2]);
  const bundler = findBundler(job.projectPath);
  if (bundler === undefined) {
    send({ kind: 'none' });
    return;
  }
  try {
    const inputs = bundler.kind === 'esbuild' ? await bundleWithEsbuild(bundler.build, job) : await bundleWithRolldown(bundler.build, job);
    send({ kind: bundler.kind, inputs });
  } catch (error: unknown) {
    send({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}

// Run as a script, not when a test imports findBundler.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      process.stderr.write(String(error instanceof Error ? (error.stack ?? error) : error));
      process.exit(1);
    },
  );
}
