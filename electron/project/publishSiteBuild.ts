// How a site builds, read as data only: publishing never runs site code to find out.
import { PLATFORM_LIMITS } from '../../shared/core/limits';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Data, Effect } from 'effect';
import { runOrThrow } from '../lib/processRunner';

/** A package.json or Astro config larger than this is not one publishing should read; both are a few KiB in practice. */
// The site's own file, read whole: only the platform's string ceiling bounds it.
const SITE_FILE_BYTES_MAX = PLATFORM_LIMITS.stringUnitsMax;
const ASTRO_CONFIG_NAMES = ['astro.config.mjs', 'astro.config.ts', 'astro.config.mts', 'astro.config.js', 'astro.config.cjs'] as const;

/** A site file that is there and cannot be read. `cause` is the error a Promise caller is thrown. */
export class SiteFileFailure extends Data.TaggedError('SiteFileFailure')<{ readonly cause: unknown }> {}

export const readAstroConfig = Effect.fnUntraced(function* (root: string): Effect.fn.Return<string | undefined, SiteFileFailure> {
  for (const name of ASTRO_CONFIG_NAMES) {
    const source = yield* readSiteFile(path.join(root, name));
    if (source !== undefined) {
      return source;
    }
  }
  return undefined;
});

/** The build folder, `./dist` unless the Astro config names a literal one inside the site; undefined when it names one that cannot be trusted. */
export function outputDirectory(config: string | undefined): string | undefined {
  const named = /\boutDir\s*:\s*([^,\n}]+)/.exec(config ?? '');
  if (named === null) {
    return './dist';
  }
  const literal = /^['"`]([^'"`]+)['"`]\s*$/.exec(named[1]?.trim() ?? '');
  const directory = literal?.[1];
  if (directory === undefined) {
    return undefined;
  }
  const normalized = path.posix.normalize(directory.replace(/^\.\//, ''));
  if (path.posix.isAbsolute(normalized)) {
    return undefined;
  }
  if (normalized === '.' || normalized.split('/').includes('..')) {
    return undefined;
  }
  return `./${normalized.replace(/\/$/, '')}`;
}

/** One small site file's text, or undefined when it is missing or too large to be what it claims to be. */
export function readSiteFile(filename: string): Effect.Effect<string | undefined, SiteFileFailure> {
  return Effect.tryPromise({
    try: async () => {
      const metadata = await stat(filename);
      return metadata.size > SITE_FILE_BYTES_MAX ? undefined : await readFile(filename, 'utf8');
    },
    catch: (cause: unknown) => new SiteFileFailure({ cause }),
  }).pipe(
    Effect.catchIf(
      (failure) => failure.cause instanceof Error && 'code' in failure.cause && failure.cause.code === 'ENOENT',
      () => Effect.succeed(undefined),
    ),
  );
}

function siteFileError(failure: SiteFileFailure): Error {
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

// The Promise edges, for callers not yet converted.

export function astroConfigSource(root: string): Promise<string | undefined> {
  return runOrThrow(readAstroConfig(root), siteFileError);
}

export function siteFile(filename: string): Promise<string | undefined> {
  return runOrThrow(readSiteFile(filename), siteFileError);
}
