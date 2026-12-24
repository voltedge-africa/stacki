// How a site deploys to Netlify. Netlify's own files are read and never written.
//
// Two ways, chosen by the site:
// - netlify.toml names a build command: the CLI runs Netlify's build (that command, its plugins and headers), which
//   first clears .netlify/v1, so the command must produce the output again.
// - otherwise: Stacki's build, already run in the publish snapshot, is uploaded with --no-build. A Netlify build with
//   no command would clear the adapter's functions in .netlify/v1 and rebuild nothing.
// --dir is always passed unless netlify.toml names the publish folder of its own build: with no folder named, the CLI
// would upload the whole project.
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseTOML } from 'smol-toml';
import { assert } from '../../shared/core/assert';
import { record, text } from '../../shared/core/boundary';
import { toRecord } from '../../shared/core/record';
import { err, type Result } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { DescribedError } from '../../shared/properties/describedError';
import { hostingCommand, type PublishCommand } from '../../shared/properties/publishCommands';
import type { NetlifyHosting } from '../../shared/properties/publishNetlify';
import { Data, Effect } from 'effect';
import { runOrThrow, runToResult } from '../lib/processRunner';
import { readAstroConfig, outputDirectory, readSiteFile, type SiteFileFailure } from './publishSiteBuild';
import { netlifyCall } from './publishNetlifyCommand';
import { netlifyDeployProblem } from './publishNetlify';

const NETLIFY_ADAPTER = '@astrojs/netlify';
/** Astro adapters that build the site for another host. */
const OTHER_HOST_ADAPTERS = ['@astrojs/node', '@astrojs/vercel', '@astrojs/cloudflare', '@deno/astro-adapter'] as const;
// The deploy's JSON is the last object printed; a build log cannot start more lines with a brace than this is asked to try.
const RESULT_CANDIDATES_MAX = 64;
const IDENTIFIER_CHARS_MAX = 100;

export type NetlifyBuildPlan =
  // `directory` is absent when netlify.toml names the publish folder itself.
  { readonly kind: 'netlify-build'; readonly directory?: string } | { readonly kind: 'prebuilt'; readonly directory: string };

interface NetlifySettings {
  readonly command: boolean;
  readonly publish?: string;
  readonly base: string;
}

/** A Netlify deploy that cannot go ahead, or did not. `problem` is the sentence a caller shows. */
export class NetlifyDeployFailure extends Data.TaggedError('NetlifyDeployFailure')<{ readonly problem: Described }> {}

function deployFailure(problem: Described): NetlifyDeployFailure {
  return new NetlifyDeployFailure({ problem });
}

/** How this site would deploy, or why it cannot. Read before Publish builds anything, and again when it deploys. */
export const planNetlifyBuild = Effect.fnUntraced(function* (
  root: string,
  contexts: readonly string[] = ['production'],
): Effect.fn.Return<NetlifyBuildPlan, NetlifyDeployFailure | SiteFileFailure> {
  assert(path.isAbsolute(root), 'A Netlify deploy reads an absolute site folder');
  const { command, publish, base } = yield* netlifySettings(root, contexts);
  const config = yield* readAstroConfig(path.join(root, base));
  const adapter = adapterProblem(config ?? '');
  if (adapter !== undefined) {
    return yield* deployFailure(adapter);
  }
  const named = publish ?? outputDirectory(config);
  const directory = named === undefined ? undefined : siteDirectory(base, named);
  if (directory === undefined) {
    return yield* deployFailure(described('publish.netlify.error.outputFolder'));
  }
  if (!command) {
    return { kind: 'prebuilt', directory };
  }
  return publish === undefined ? { kind: 'netlify-build', directory } : { kind: 'netlify-build' };
});

export function netlifyDeployCommand(hosting: NetlifyHosting, plan: NetlifyBuildPlan): PublishCommand {
  const command = hostingCommand(hosting);
  switch (plan.kind) {
    case 'prebuilt':
      return { ...command, arguments: [...command.arguments, '--no-build', '--dir', plan.directory] };
    case 'netlify-build':
      return {
        ...command,
        // Netlify's build defaults to the `dev` context; a production deploy takes production's variables.
        arguments: [...command.arguments, '--context', 'production', ...(plan.directory === undefined ? [] : ['--dir', plan.directory])],
      };
    default: {
      const exhaustive: never = plan;
      return exhaustive;
    }
  }
}

/** One production deploy. `run` runs the CLI and answers what it printed to standard output. */
export const deployToNetlify = Effect.fnUntraced(function* <Failure>(
  root: string,
  hosting: NetlifyHosting,
  run: (command: PublishCommand) => Effect.Effect<string, Failure>,
): Effect.fn.Return<void, NetlifyDeployFailure | SiteFileFailure | Failure> {
  const plan = yield* planNetlifyBuild(root);
  if (plan.kind === 'prebuilt') {
    yield* checkBuildOutput(root, plan.directory);
  }
  // Asked first because `netlify deploy` run without a terminal CREATES a new site when it cannot read the one
  // named by --site (a deleted site, another account). It also reports a dead sign-in or an outage in plain words.
  yield* checkNetlifySite(root, hosting);
  const output = yield* run(netlifyDeployCommand(hosting, plan));
  const deployed = netlifyDeployResult(output);
  if (deployed === undefined) {
    return yield* deployFailure(described('publish.netlify.error.unconfirmed'));
  }
  if (deployed.siteId !== hosting.siteId) {
    return yield* deployFailure(described('publish.netlify.error.otherSite'));
  }
});

export const checkNetlifySite = Effect.fnUntraced(function* (root: string, hosting: NetlifyHosting): Effect.fn.Return<void, NetlifyDeployFailure> {
  const site = yield* netlifyCall(root, 'getSite', { site_id: hosting.siteId }).pipe(
    Effect.mapError((failure) => deployFailure(netlifyDeployProblem(failure.reason))),
  );
  // The API also answers to a site's domain; the deploy must name the id it confirms.
  if (toRecord(site)?.['id'] !== hosting.siteId) {
    return yield* deployFailure(described('publish.netlify.error.siteNotFound'));
  }
});

/** The site and deploy ids `netlify deploy --json` prints after any build log, or undefined when it printed none. */
export function netlifyDeployResult(output: string): { readonly siteId: string; readonly deployId: string } | undefined {
  const starts = [...output.matchAll(/^\{/gm)].map((match) => match.index).slice(-RESULT_CANDIDATES_MAX);
  for (const start of starts.reverse()) {
    let value: unknown;
    try {
      value = JSON.parse(output.slice(start).trim());
    } catch {
      continue;
    }
    const fields = toRecord(value);
    const siteId = fields?.['site_id'];
    const deployId = fields?.['deploy_id'];
    if (typeof siteId === 'string' && typeof deployId === 'string') {
      if (siteId.length <= IDENTIFIER_CHARS_MAX && deployId.length > 0 && deployId.length <= IDENTIFIER_CHARS_MAX) {
        return { siteId, deployId };
      }
    }
  }
  return undefined;
}

// Another host's adapter, or on-demand rendering with no adapter, cannot run on Netlify.
function adapterProblem(config: string): Described | undefined {
  if (config.includes(NETLIFY_ADAPTER)) {
    return undefined;
  }
  if (OTHER_HOST_ADAPTERS.some((name) => config.includes(name))) {
    return described('publish.netlify.error.otherAdapter');
  }
  if (/\boutput\s*:\s*['"`]server['"`]/.test(config)) {
    return described('publish.netlify.error.adapterNeeded');
  }
  return undefined;
}

// netlify.toml's build settings, with the deploy's contexts winning, later ones over earlier, as they do for Netlify.
const netlifySettings = Effect.fnUntraced(function* (
  root: string,
  contexts: readonly string[],
): Effect.fn.Return<NetlifySettings, NetlifyDeployFailure | SiteFileFailure> {
  const filename = path.join(root, 'netlify.toml');
  const source = yield* readSiteFile(filename);
  if (source === undefined) {
    if (existsSync(filename)) {
      return yield* deployFailure(described('publish.netlify.error.config'));
    }
    return { command: false, base: '' };
  }
  return yield* Effect.try({
    try: () => parseNetlifySettings(source, contexts),
    catch: () => deployFailure(described('publish.netlify.error.config')),
  });
});

function parseNetlifySettings(source: string, contexts: readonly string[]): NetlifySettings {
  const file = record(parseTOML(source));
  const declared = optionalTable(file['context']);
  let build: Readonly<Record<string, unknown>> = optionalTable(file['build']);
  for (const context of contexts) {
    build = { ...build, ...optionalTable(declared[context]) };
  }
  const base = build['base'] === undefined ? '' : netlifyBase(text(build['base']));
  const command = build['command'] === undefined ? '' : text(build['command']);
  const publish = build['publish'] === undefined ? undefined : text(build['publish']);
  return { command: command.trim() !== '', base, ...(publish === undefined ? {} : { publish }) };
}

function netlifyBase(input: string): string {
  if (input === '' || input === '/' || input === '.') {
    return '';
  }
  const base = siteDirectory('', input);
  if (base === undefined) {
    throw new Error('netlify.toml base must stay inside the project');
  }
  return base;
}

/** A folder inside the site, never the site itself: uploading the project root would publish its source. */
export function siteDirectory(base: string, input: string): string | undefined {
  if (input.length > 256) {
    return undefined;
  }
  const relative = input.replace(/^(?:\.\/|\/)+/, '');
  if (relative.split('/').includes('..')) {
    return undefined;
  }
  const folder = path.posix.normalize(relative).replace(/\/$/, '');
  if (folder === '' || folder === '.') {
    return undefined;
  }
  return base === '' ? folder : path.posix.join(base, folder);
}

export const checkBuildOutput = Effect.fnUntraced(function* (root: string, directory: string): Effect.fn.Return<void, NetlifyDeployFailure> {
  const folder = path.join(root, directory);
  if (!existsSync(folder)) {
    return yield* deployFailure(described('publish.netlify.error.outputFolder'));
  }
  const relative = yield* Effect.promise(async () => path.relative(await realpath(root), await realpath(folder)));
  if (relative === '' || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    return yield* deployFailure(described('publish.netlify.error.outputFolder'));
  }
});

// The Promise edges, for callers not yet converted.

function deployError(failure: NetlifyDeployFailure | SiteFileFailure): Error {
  if (failure instanceof NetlifyDeployFailure) {
    return new DescribedError(failure.problem);
  }
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

export async function netlifyBuildPlan(root: string, contexts: readonly string[] = ['production']): Promise<Result<NetlifyBuildPlan, Described>> {
  const result = await runToResult(planNetlifyBuild(root, contexts));
  if (result.ok) {
    return result;
  }
  if (result.error instanceof NetlifyDeployFailure) {
    return err(result.error.problem);
  }
  throw deployError(result.error);
}

export function requireNetlifySite(root: string, hosting: NetlifyHosting): Promise<void> {
  return runOrThrow(checkNetlifySite(root, hosting), deployError);
}

export function requireBuildOutput(root: string, directory: string): Promise<void> {
  return runOrThrow(checkBuildOutput(root, directory), deployError);
}

function optionalTable(input: unknown): Readonly<Record<string, unknown>> {
  return input === undefined ? {} : record(input);
}
