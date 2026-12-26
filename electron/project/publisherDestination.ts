// One destination's publish, from checks to record. It shares nothing with production's flow that could write to
// production: it never commits to or pushes the person's branch, runs only this destination's hooks, and keeps its own
// receipt. Progress and the outcome are reported through `show`, as the same states the Publish popup draws.
//
// One publish targets exactly one destination. Settings are read again at the moment anything leaves this computer: if
// the destination, production or a neighbouring destination changed meanwhile, the checks are made against what is
// saved now, and a destination that was itself edited is refused.
import { isDeepStrictEqual } from 'node:util';
import * as Effect from 'effect/Effect';
import { assert } from '../../shared/core/assert';
import { err, ok, type AppError, type Result } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import {
  destinationBranch,
  destinationBuildsLocally,
  findDestination,
  otherDestinations,
  type Destination,
  type DestinationId,
  type PublishDestinations,
} from '../../shared/properties/publishDestinations';
import { destinationConflict } from '../../shared/properties/publishDestinationConflicts';
import type { CustomDeploy, PublishConfig } from '../../shared/properties/publishConfig';
import { parseDesktopPublishProgress, type DesktopPublishState, type PublishedDestination } from '../../shared/properties/publishState';
import { readPublishConfig } from './publishConfig';
import { publishSnapshot, publishSource, type PublishSource } from './publishSnapshot';
import { publishingEnvironment, publishingRemote } from './publishGitHub';
import { publishFilesystemFailure, publishGit, publishHead } from './publishGitCommand';
import type { PublishRepository } from './publishCommit';
import type { PublishTemporarySeams } from './publishTemporary';
import { destinationConfiguration, keepReceipt } from './publishReceipt';
import {
  checkDestination,
  deployDestination,
  destinationScripts,
  readPublishDestinations,
  type DestinationJob,
  type DestinationServices,
} from './publishDestination';
import { destinationRefused, destinationUnusable, type DestinationFailure } from './publishDestinationWorker';
import { checkBranch, pushBranch, type DestinationBranchTarget } from './publishDestinationBranch';
import type { DeployLinkStore } from './deployLinkStore';
import { postDeployRequest, type DeployTransport } from './deployRequest';
import type { PublishRun } from './publishRun';
import type { CommandWatch } from './publishCommands';

type Problem = Pick<AppError, 'message' | 'messageRef'>;

export interface DestinationPublish {
  readonly root: string;
  readonly id: DestinationId;
  readonly show: (state: DesktopPublishState) => void;
  /** Told what is confirmed and what is under way. The caller owns it, so it can report them if this job ends early. */
  readonly run: PublishRun;
  readonly temporary: PublishTemporarySeams;
  readonly services: DestinationServices;
  readonly deployLinks: DeployLinkStore | undefined;
  readonly transport: DeployTransport;
}

/** The saved settings a destination publish stands on. */
interface Settings {
  readonly config: PublishConfig;
  readonly destination: Destination;
  readonly others: readonly Destination[];
}

interface Job extends Settings {
  /** Present only for a destination that pushes its branch. */
  readonly branch: { readonly repository: PublishRepository; readonly target: DestinationBranchTarget } | undefined;
}

export const publishDestinationJob = Effect.fnUntraced(function* (publish: DestinationPublish): Effect.fn.Return<void> {
  const settings = readSettings(publish);
  const named: { readonly destination?: PublishedDestination } = settings.ok ? { destination: published(settings.value.destination) } : {};
  // Every state of this publish says which destination it is about.
  const show = (state: DesktopPublishState) => publish.show(state.kind === 'idle' || state.kind === 'review-open' ? state : { ...state, ...named });
  const labelled: DestinationPublish = { ...publish, show };
  const work = Effect.gen(function* () {
    if (!settings.ok) {
      return yield* destinationRefused(settings.error);
    }
    const job = yield* prepareJob(labelled, settings.value);
    return yield* runJob(labelled, job);
  });
  const outcome = yield* work.pipe(
    Effect.match({
      onSuccess: (job) => ({ ok: true as const, job }),
      onFailure: (failure: DestinationFailure) => ({ ok: false as const, problem: failure.problem }),
    }),
  );
  if (!outcome.ok) {
    const { message, messageRef } = outcome.problem;
    show({ kind: 'failed', message, ...(messageRef === undefined ? {} : { messageRef }), ...publish.run.completed() });
    return;
  }
  show(doneState(publish.run, outcome.job.destination));
});

function doneState(run: PublishRun, destination: Destination): DesktopPublishState {
  const handoff = handedTo(destination);
  return { kind: 'done', ...run.completed(), ...(handoff === undefined ? {} : { handoff }) };
}

/** What a destination with a host of its own was handed, which is all Webstudio can say happened. */
function handedTo(destination: Destination): CustomDeploy | undefined {
  const { kind } = destination.target;
  return kind === 'script' ? 'script' : kind === 'link' ? 'link' : kind === 'github-branch' ? 'github' : undefined;
}

export function published(destination: Destination): PublishedDestination {
  return { id: destination.id, label: destination.label };
}

function readSettings(publish: Pick<DestinationPublish, 'root' | 'id'>): Result<Settings, Problem> {
  let config: PublishConfig;
  let saved: PublishDestinations;
  try {
    config = readPublishConfig(publish.root);
    saved = readPublishDestinations(publish.root);
  } catch (error: unknown) {
    return publishFilesystemFailure(error);
  }
  const destination = findDestination(saved, publish.id);
  if (destination === undefined) {
    return err(described('publish.destination.error.notSetUp'));
  }
  return ok({ config, destination, others: otherDestinations(saved.destinations, publish.id) });
}

function checkedAt(publish: DestinationPublish, settings: Settings, root: string): DestinationJob {
  const { config, destination, others } = settings;
  return { project: publish.root, root, config, destination, others };
}

/** Everything that can refuse, asked before anything is built, pushed or sent. */
const prepareJob = Effect.fnUntraced(function* (publish: DestinationPublish, settings: Settings): Effect.fn.Return<Job, DestinationFailure> {
  const { config, destination } = settings;
  // A project that publishes through review sends nothing out directly, to any destination.
  if (config.githubWorkflow?.kind === 'pull-request') {
    return yield* destinationRefused(described('publish.destination.error.review'));
  }
  yield* checkDestination(checkedAt(publish, settings, publish.root), publish.services);
  if (destination.target.kind === 'link') {
    yield* destinationLink(publish, settings);
  }
  const name = destinationBranch(destination.target);
  if (name === undefined) {
    return { ...settings, branch: undefined };
  }
  const repository = yield* destinationRepository(publish.root, config);
  const head = yield* publishHead(publish.root).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
  const production = yield* productionBranchNames(publish, settings);
  const target = { branch: name, label: destination.label, productionBranches: production };
  yield* checkBranch(publish.root, repository, target, head).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
  return { ...settings, branch: { repository, target } };
});

/**
 * Branches a host is known to deploy as production, beyond GitHub's default. A Pages project, production's or another
 * destination's own, is asked for its own: the settings' copy may be out of date. Other hosts' choices are not
 * Webstudio's to read.
 */
const productionBranchNames = Effect.fnUntraced(function* (
  publish: DestinationPublish,
  settings: Settings,
): Effect.fn.Return<readonly string[], DestinationFailure> {
  const own = settings.others.flatMap((other) =>
    other.target.kind === 'host' && other.target.hosting.provider === 'cloudflare' ? [other.target.hosting] : [],
  );
  const { hosting } = settings.config;
  const projects = [...(hosting.provider === 'cloudflare' ? [hosting] : []), ...own];
  const names: string[] = [];
  for (const project of projects) {
    const branch = yield* publish.services
      .pagesProductionBranch(publish.root, project)
      .pipe(Effect.mapError(() => destinationRefused(described('publish.destination.error.pagesUnconfirmed', { label: settings.destination.label }))));
    names.push(project.branch, branch);
  }
  return names;
});

const destinationRepository = Effect.fnUntraced(function* (root: string, config: PublishConfig): Effect.fn.Return<PublishRepository, DestinationFailure> {
  const remote = yield* publishingRemote(root, config).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
  const environment = yield* publishingEnvironment(root, config).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
  const branch = yield* publishGit(root, ['symbolic-ref', '--short', 'HEAD']).pipe(
    Effect.mapError(() => destinationRefused(described('error.publish.chooseBranch'))),
  );
  return { remote, environment, branch: branch.trim() };
});

function destinationLink(publish: DestinationPublish, settings: Settings): Effect.Effect<string, DestinationFailure> {
  const store = publish.deployLinks;
  if (store === undefined) {
    return Effect.fail(destinationRefused(described('publish.custom.link.unavailable')));
  }
  const others = settings.others.map((other) => other.id);
  // What the store rejects with is a fault, not a refusal; it ends the run as unexpected.
  return Effect.promise(() => store.linkToSend(publish.root, publish.id, others)).pipe(
    Effect.flatMap((link) => (link.ok ? Effect.succeed(link.value) : Effect.fail(destinationRefused(link.error)))),
  );
}

/**
 * The settings as they are saved at the moment something is about to leave this computer. The destination must be the
 * one that was built; production and the other destinations are taken as they are now, and checked against again.
 */
const settingsNow = Effect.fnUntraced(function* (publish: DestinationPublish, job: Job): Effect.fn.Return<Settings, DestinationFailure> {
  const now = readSettings(publish);
  if (!now.ok) {
    return yield* destinationRefused(now.error);
  }
  const { destination, config, others } = now.value;
  // Only where production deploys is compared: Webstudio itself rewrites other parts of publish.json, such as the site's address.
  const moved = !isDeepStrictEqual(config.hosting, job.config.hosting) || !isDeepStrictEqual(config.customHosting, job.config.customHosting);
  if (moved || !isDeepStrictEqual(destination, job.destination)) {
    return yield* destinationRefused(described('publish.destination.error.changed', { label: job.destination.label }));
  }
  if (config.githubWorkflow?.kind === 'pull-request') {
    return yield* destinationRefused(described('publish.destination.error.review'));
  }
  const conflict = destinationConflict(config, destination, others);
  if (!conflict.ok) {
    return yield* destinationRefused(conflict.error);
  }
  return now.value;
});

const runJob = Effect.fnUntraced(function* (publish: DestinationPublish, job: Job): Effect.fn.Return<Job, DestinationFailure> {
  const { destination } = job;
  publish.run.handsTo(handedTo(destination));
  if (destination.afterPublish.length > 0) {
    publish.run.owesAfterScripts();
  }
  const hooks = destination.beforePublish.length + destination.afterPublish.length > 0;
  // A destination its host builds, with no hooks, runs nothing here: no checkout, no installed dependencies needed.
  const checkout = destinationBuildsLocally(destination.target) || hooks;
  const work = Effect.gen(function* () {
    if (checkout) {
      const snapshot = yield* publishSnapshot(publish.root, publish.temporary).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
      return yield* publishCaptured(publish, job, snapshot, snapshot.root);
    }
    const source = yield* publishSource(publish.root, publish.temporary).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
    return yield* publishCaptured(publish, job, source, publish.root);
  });
  // Decided before the publish folder is removed: a stop during the removal must not replace a failure.
  yield* Effect.scoped(work.pipe(Effect.tapError((failure) => Effect.sync(() => publish.run.fail(failure.problem)))));
  return job;
});

const publishCaptured = Effect.fnUntraced(function* (
  publish: DestinationPublish,
  job: Job,
  source: PublishSource,
  directory: string,
): Effect.fn.Return<void, DestinationFailure> {
  const { destination } = job;
  const { label } = destination;
  const { run } = publish;
  publish.show(running(described('publish.destination.step.building', { label }), 1));
  const build = destinationBuildsLocally(destination.target) ? [destination.buildScript] : [];
  yield* run.local((watch) => scripts(directory, destination, [...destination.beforePublish, ...build], watch));
  // Said as soon as nothing is left to do, so a stop that arrives afterwards does not call a finished publish stopped.
  const finishIfLast = Effect.sync(() => {
    if (destination.afterPublish.length === 0) {
      publish.show(doneState(run, destination));
    }
  });
  const record = (url: string | undefined) =>
    keepReceipt(
      publish.root,
      {
        version: 1,
        tree: source.tree,
        configuration: destinationConfiguration(job.config, destination),
        publishedAtMs: Date.now(),
        ...(url === undefined ? {} : { url }),
      },
      destination.id,
    ).pipe(Effect.mapError((failure) => destinationUnusable(failure.cause)));
  const branchOnly = destination.target.kind === 'github-branch';
  if (job.branch !== undefined) {
    const { target, repository } = job.branch;
    assert(destinationBranch(destination.target) === target.branch, 'The pushed branch is the destination’s saved branch');
    publish.show(running(described('publish.destination.step.pushing', { branch: target.branch }), 2));
    const reached = Effect.sync(() => run.parts.add('github'));
    // For a destination that is only its branch, the push is the publish: it is recorded with it.
    const recorded = record(undefined).pipe(Effect.andThen(finishIfLast));
    yield* pushCaptured(publish, job, repository, source, reached.pipe(Effect.andThen(branchOnly ? recorded : Effect.void)));
  }
  if (!branchOnly) {
    const watch = run.watch(() => run.sending('hosting'));
    yield* run.attempt(deployStep(publish, job, directory, watch), {
      confirmed: (deployed) => Effect.sync(() => run.parts.add('hosting')).pipe(Effect.andThen(record(deployed?.url)), Effect.andThen(finishIfLast)),
    });
  }
  publish.show(running(described('publish.status.step.afterScripts'), 4));
  if (destination.afterPublish.length === 0) {
    return;
  }
  yield* run.attempt(scripts(directory, destination, destination.afterPublish, run.afterScriptsWatch()), {
    confirmed: () => Effect.sync(() => publish.show(doneState(run, destination))),
  });
});

function scripts(directory: string, destination: Destination, names: readonly string[], watch?: CommandWatch): Effect.Effect<void, DestinationFailure> {
  return destinationScripts(directory, destination, names, watch).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
}

const pushCaptured = Effect.fnUntraced(function* (
  publish: DestinationPublish,
  job: Job,
  repository: PublishRepository,
  source: PublishSource,
  confirmed: Effect.Effect<void, DestinationFailure>,
): Effect.fn.Return<void, DestinationFailure> {
  const now = yield* settingsNow(publish, job);
  // The host's production branch is asked again too: the build may have taken minutes.
  const production = yield* productionBranchNames(publish, now);
  assert(job.branch !== undefined, 'Only a destination with a branch pushes one');
  const target = { ...job.branch.target, productionBranches: production };
  yield* pushBranch(publish.root, repository, target, source, { run: publish.run, confirmed }).pipe(
    Effect.mapError((failure) => (failure._tag === 'DestinationBranchFailure' ? destinationRefused(failure.problem) : failure)),
  );
});

/** The destination's own last step: its deploy link, its provider or its script. A pushed branch needs none. */
const deployStep = Effect.fnUntraced(function* (
  publish: DestinationPublish,
  job: Job,
  directory: string,
  watch: CommandWatch,
): Effect.fn.Return<{ readonly url?: string }, DestinationFailure> {
  const { kind } = job.destination.target;
  assert(kind !== 'github-branch', 'A destination that is only its branch has no deploy step');
  const { label } = job.destination;
  const step =
    kind === 'link'
      ? described('publish.status.step.deployLink')
      : kind === 'script'
        ? described('publish.status.step.deployScript')
        : described('publish.destination.step.deploying', { label });
  publish.show(running(step, 3));
  const now = yield* settingsNow(publish, job);
  if (kind === 'link') {
    const link = yield* destinationLink(publish, now);
    publish.run.sending('hosting');
    yield* postDeployRequest(link, publish.transport).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
    return {};
  }
  return yield* deployDestination(checkedAt(publish, now, directory), publish.services, watch);
});

function running(step: Described, completed: number): DesktopPublishState {
  return {
    kind: 'running',
    step: step.message,
    ...(step.messageRef === undefined ? {} : { stepRef: step.messageRef }),
    progress: parseDesktopPublishProgress({ completed, total: 5 }),
  };
}
