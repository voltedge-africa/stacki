import { realpath } from 'node:fs/promises';
import path from 'node:path';
import * as Cause from 'effect/Cause';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as Scope from 'effect/Scope';
import { submitReview } from './publishReview';
import { assert } from '../../shared/core/assert';
import type { AppError } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { DescribedError } from '../../shared/properties/describedError';
import { readPublishConfig } from './publishConfig';
import { ensureToolPath } from '../lib/nodeTools';
import { deploysFromWebstudio, parsePublishCommitMessage, type PublishConfig, type PublishTarget } from '../../shared/properties/publishConfig';
import type { DeployLinkStore } from './deployLinkStore';
import { findDestination, requestedDestination, type DestinationId, type PublishRequestTarget } from '../../shared/properties/publishDestinations';
import { DESTINATION_SERVICES, readPublishDestinations, type DestinationServices } from './publishDestination';
import { publishDestinationJob, published } from './publisherDestination';
import { PublishRun, type PublishOutcome } from './publishRun';
import { DEPLOY_TRANSPORT, postDeployRequest, type DeployTransport } from './deployRequest';
import {
  parseDesktopPublishProgress,
  parsePublishRunId,
  type BackgroundPublish,
  type DesktopPublishState,
  type PublishedDestination,
  type PublishRunId,
} from '../../shared/properties/publishState';
import { deployToHosting, publishScripts, requireHostingReady, type CommandWatch } from './publishCommands';
import { publishSnapshot, publishSource, type PublishCaptureFailure, type PublishSource, type PublishSnapshot } from './publishSnapshot';
import { publishingEnvironment, publishingRemote, recordPublished } from './publishGitHub';
import { deploymentConfiguration, keepReceipt } from './publishReceipt';
import { PUBLISH_TEMPORARY_SEAMS, sweepTemporaries, type PublishTemporarySeams } from './publishTemporary';
import { publishFilesystemFailure, publishGit } from './publishGitCommand';
import { faultForLog } from './publishFaultLog';
import { checkIncoming, commitSource, remoteHolds, requireMessage, type PublishRepository } from './publishCommit';
import { translateMain } from '../lib/mainLocale';

type PublishPlan =
  | { readonly kind: 'github'; readonly repository: PublishRepository }
  | { readonly kind: 'hosting'; readonly repository: PublishRepository | undefined };

interface PublishJob {
  readonly root: string;
  readonly config: PublishConfig;
  readonly target: PublishTarget;
  readonly plan: PublishPlan;
  readonly message: string | undefined;
}

interface PublishPush {
  readonly warning: Described | undefined;
}

type Problem = Pick<AppError, 'message' | 'messageRef'>;

/** A step of production's publish that did not succeed. The run ends in the failed state with `problem`'s sentence. */
class PublishJobFailure extends Data.TaggedError('PublishJobFailure')<{ readonly problem: Problem }> {}

function jobFailed(problem: Problem): PublishJobFailure {
  return new PublishJobFailure({ problem });
}

/** What a step could not use, said in its own words. */
function jobUnusable(cause: unknown): PublishJobFailure {
  const failure = publishFilesystemFailure(cause);
  assert(!failure.ok, 'A filesystem failure is a failure');
  return jobFailed(failure.error);
}

// The failures of the steps below each carry either the sentence to show or what was thrown.
function jobProblem(failure: { readonly problem: Problem } | { readonly cause: unknown }): PublishJobFailure {
  return 'problem' in failure ? jobFailed(failure.problem) : jobUnusable(failure.cause);
}

// One job per desktop process bounds concurrency and prevents overlapping commits and pushes. A run stays `running`
// until its processes are gone and its temporary folder is released, so the next one cannot overlap it.
export class DesktopPublisher {
  private project = '';
  private current: DesktopPublishState = { kind: 'idle' };

  private readonly deployLinks: DeployLinkSender;
  private readonly destinationServices: DestinationServices;
  /** The newest started run; its id is how a stop or a dismissal names it. */
  private active: PublishRun | undefined;
  private runs = 0;

  // The seams let a test make directory removal fail the way Windows does, without a real lock, and stand in
  // for the network a deploy link is sent over.
  constructor(
    private readonly temporary: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS,
    options: { readonly deployLinks?: DeployLinkStore; readonly transport?: DeployTransport; readonly destinations?: DestinationServices } = {},
  ) {
    this.deployLinks = { store: options.deployLinks, transport: options.transport ?? DEPLOY_TRANSPORT };
    this.destinationServices = options.destinations ?? DESTINATION_SERVICES;
  }

  state(root: string): DesktopPublishState {
    return this.project === root ? this.current : { kind: 'idle' };
  }

  /** The state with the run it belongs to, for a caller that may stop or dismiss it. */
  report(root: string): DesktopPublishState {
    const state = this.state(root);
    const run = this.active;
    if (state.kind === 'idle' || run === undefined) {
      return state;
    }
    // Once the outcome is decided only cleanup is left, and there is nothing for Stop to do.
    if (state.kind === 'running' && state.stop === undefined && run.outcome !== undefined) {
      return { ...state, run: run.id, stop: 'unavailable' };
    }
    return { ...state, run: run.id };
  }

  start(root: string, target: PublishRequestTarget, commitMessage?: string): DesktopPublishState {
    if (this.current.kind === 'running') {
      if (this.project === root) {
        return this.report(root);
      }
      throw new Error(translateMain('error.publish.anotherRunning'));
    }
    const message = commitMessage === undefined ? undefined : parsePublishCommitMessage(commitMessage);
    this.project = root;
    this.runs += 1;
    const destination = requestedDestination(target);
    const run = new PublishRun(parsePublishRunId(this.runs), destination === undefined ? 'production' : 'destination', this.temporary.log);
    this.active = run;
    const preparing = described('error.publish.preparing');
    const named = destination === undefined ? {} : namedDestination(root, destination);
    this.current = { kind: 'running', step: preparing.message, stepRef: preparing.messageRef, ...named };
    if (destination !== undefined) {
      // A flow of its own: nothing production's publish does (a commit, a push of this branch) can happen here.
      void this.run(run, this.publishDestination(root, destination, run));
    } else {
      assert(target === 'all' || target === 'github' || target === 'hosting', 'A request without a destination is production’s');
      void this.run(run, this.publish(root, target, message, run));
    }
    return this.report(root);
  }

  /** Stops that run by interrupting it. A stale id has no effect, and neither does a second stop or a finished run. */
  stop(id: PublishRunId): DesktopPublishState {
    const run = this.active;
    if (run === undefined || run.id !== id) {
      return { kind: 'idle' };
    }
    const state = this.current;
    if (state.kind === 'running' && state.stop === undefined && run.outcome === undefined) {
      const stopping = described('publish.status.step.stopping');
      this.current = { ...state, step: stopping.message, stepRef: stopping.messageRef, stop: 'requested' };
      run.stop();
    }
    return this.report(this.project);
  }

  /** The publish of a project other than the one that is open, which may have been closed since it started. */
  background(openProject: string | undefined): BackgroundPublish {
    const run = this.active;
    if (run === undefined || this.project === openProject) {
      return { kind: 'none' };
    }
    const state = this.report(this.project);
    return state.kind === 'idle' ? { kind: 'none' } : { kind: 'publish', run: run.id, projectName: path.basename(this.project), state };
  }

  /** Forgets how that run ended, once it has been read. A running one is left alone. */
  dismiss(id: PublishRunId): DesktopPublishState {
    if (this.active?.id !== id) {
      return { kind: 'idle' };
    }
    if (this.current.kind !== 'running') {
      this.current = { kind: 'idle' };
    }
    return this.report(this.project);
  }

  /**
   * Every started run ends in a terminal state, set once, after the work and its cleanup. Expected failures are Results
   * handled inside the work; anything thrown is unexpected, possibly a broken invariant. It is logged with its stack, so
   * a programmer error stays loud, and it also fails the run: left running, the dialog could never be dismissed, no
   * other project could publish, and only a restart would recover.
   */
  private async run(run: PublishRun, work: Effect.Effect<void>): Promise<void> {
    const exit = await Effect.runPromiseExit(work, { signal: run.signal });
    if (Exit.isFailure(exit) && Cause.hasDies(exit.cause)) {
      this.temporary.log(`[publish] unexpected error: ${faultForLog(Cause.squash(exit.cause))}`);
    }
    assert(run === this.active, 'No run starts while another is running');
    assert(this.current.kind === 'running', 'A run is running until it ends here');
    const { destination } = this.current;
    const named = destination === undefined ? {} : { destination };
    // An outcome already decided stands: neither a stop nor a throw during later cleanup undoes what was published.
    if (run.outcome === undefined) {
      assert(Exit.isFailure(exit), 'Work that succeeds has decided its outcome');
      if (run.signal.aborted && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
        this.current = { ...run.stopped(), ...named };
        return;
      }
      run.fail(unexpectedProblem(Cause.squash(exit.cause)));
    }
    const { outcome } = run;
    assert(outcome !== undefined, 'A run that was not stopped has its outcome');
    this.current = { ...outcome, ...named };
  }

  /** A running step. A run that is stopping keeps saying so. */
  private showStep(state: DesktopPublishState): void {
    if (this.current.kind === 'running' && this.current.stop === undefined) {
      this.current = state;
    }
  }

  private publishDestination(root: string, id: DestinationId, run: PublishRun): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const { temporary } = this;
      ensureToolPath();
      yield* sweepTemporaries(temporary);
      const canonical = yield* projectFolder(root).pipe(
        Effect.match({
          onSuccess: (folder) => ({ folder }),
          onFailure: (failure: PublishJobFailure) => ({ failure }),
        }),
      );
      if ('failure' in canonical) {
        run.fail(canonical.failure.problem);
        return;
      }
      yield* publishDestinationJob({
        root: canonical.folder,
        id,
        show: (state) => {
          if (state.kind === 'done' || state.kind === 'failed' || state.kind === 'review-open') {
            run.decide(state);
          } else {
            this.showStep(state);
          }
        },
        run,
        temporary,
        services: this.destinationServices,
        deployLinks: this.deployLinks.store,
        transport: this.deployLinks.transport,
      });
    });
  }

  /** Production's publish. A step that fails ends the run with its sentence and what had already been confirmed. */
  private publish(root: string, target: PublishTarget, message: string | undefined, run: PublishRun): Effect.Effect<void> {
    const failed = (failure: PublishJobFailure) => Effect.sync(() => run.fail(failure.problem));
    return Effect.gen({ self: this }, function* () {
      ensureToolPath();
      // Leftovers from earlier publishes whose cleanup was blocked; bounded and never failing.
      yield* sweepTemporaries(this.temporary);
      const job = yield* preparePublishJob(root, target, message);
      run.handsTo(job.config.customHosting?.deploy);
      if (job.plan.kind === 'hosting') {
        // Before any build or push: a site that cannot deploy says so now, and the dialog can offer to set it up.
        yield* this.checkReady(job);
      }
      // The outcome is decided inside the scope, so it stands whatever removing the private folder does.
      yield* Effect.scoped(this.publishCaptured(job, run).pipe(Effect.catchTag('PublishJobFailure', failed)));
    }).pipe(Effect.catchTag('PublishJobFailure', failed));
  }

  private publishCaptured(job: PublishJob, run: PublishRun): Effect.Effect<void, PublishJobFailure, Scope.Scope> {
    return Effect.gen({ self: this }, function* () {
      // A deploy link with no hooks runs nothing here, so it needs no checkout and no installed dependencies.
      const checkout = job.plan.kind === 'hosting' && needsCheckout(job.config);
      const captured = (failure: PublishCaptureFailure) => jobFailed(failure.problem);
      const snapshot = checkout
        ? yield* publishSnapshot(job.root, this.temporary).pipe(Effect.mapError(captured))
        : { ...(yield* publishSource(job.root, this.temporary).pipe(Effect.mapError(captured))), root: job.root };
      if (job.config.githubWorkflow?.kind === 'pull-request') {
        assert(job.plan.repository !== undefined, 'Review submission has a repository');
        yield* submitReview(job.root, snapshot, job.plan.repository, fetch, run).pipe(Effect.mapError((failure) => jobFailed(failure.problem)));
        return;
      }
      if (job.plan.kind === 'github') {
        yield* this.push(job, snapshot, job.plan.repository, run, (warning) =>
          Effect.sync(() => (warning === undefined ? run.decide(doneState(run)) : run.fail(warning))),
        );
        return;
      }
      yield* this.deploy(job, snapshot, run);
    });
  }

  private checkReady(job: PublishJob): Effect.Effect<void, PublishJobFailure> {
    if (job.config.customHosting?.deploy === 'link') {
      return this.deployLink(job.root).pipe(Effect.asVoid);
    }
    return requireHostingReady(job.root, job.config).pipe(
      Effect.catch((failure) => {
        if ('problem' in failure) {
          return Effect.fail(jobFailed(failure.problem));
        }
        // A config that could not be read for an expected reason is an answer; anything else is a fault.
        return failure.cause instanceof DescribedError ? Effect.fail(jobFailed(failure.cause.problem)) : Effect.die(failure.cause);
      }),
    );
  }

  private deployLink(root: string): Effect.Effect<string, PublishJobFailure> {
    const store = this.deployLinks.store;
    if (store === undefined) {
      return Effect.fail(jobFailed(described('publish.custom.link.unavailable')));
    }
    // What the store rejects with is a fault, not a refusal; it ends the run as unexpected.
    return Effect.promise(() => store.linkToSend(root)).pipe(
      Effect.flatMap((link) => (link.ok ? Effect.succeed(link.value) : Effect.fail(jobFailed(link.error)))),
    );
  }

  /** The destination's own step: its provider's tool, the chosen script, or one request to the deploy link. */
  private runDeployment(job: PublishJob, root: string, run: PublishRun, watch: CommandWatch): Effect.Effect<void, PublishJobFailure> {
    if (job.config.customHosting?.deploy !== 'link') {
      return deployToHosting(root, job.config, productionEnvironment(job.target), watch).pipe(Effect.mapError(jobProblem));
    }
    // Read again at the moment of sending: the repository may have been reconnected while the push ran.
    return this.deployLink(job.root).pipe(
      Effect.tap(() => Effect.sync(() => run.sending('hosting'))),
      Effect.flatMap((link) => postDeployRequest(link, this.deployLinks.transport).pipe(Effect.mapError((failure) => jobFailed(failure.problem)))),
    );
  }

  /** Commits and pushes production's branch. `pushed` runs as soon as GitHub is known to hold the commit. */
  private push(
    job: PublishJob,
    source: PublishSource,
    repository: PublishRepository,
    run: PublishRun,
    pushed: (warning: Described | undefined) => Effect.Effect<void>,
  ): Effect.Effect<PublishPush, PublishJobFailure> {
    return Effect.gen({ self: this }, function* () {
      const refused = <Value, Failure extends { readonly problem: Problem }>(step: Effect.Effect<Value, Failure>) =>
        step.pipe(Effect.mapError((failure) => jobFailed(failure.problem)));
      yield* refused(requireMessage(job.root, source, job.message));
      const total = job.plan.kind === 'github' ? 3 : 5;
      this.showStep(runningState(described('publish.status.step.checkingIncoming'), 1, total));
      yield* refused(checkIncoming(job.root, repository, source.head));
      this.showStep(runningState(described('publish.status.step.committingAndPushing'), 2, total));
      const committed = yield* refused(commitSource(job.root, source, repository.branch, job.message, run));
      const push = publishGit(job.root, ['push', repository.remote, `${committed}:refs/heads/${repository.branch}`], {
        env: repository.environment,
        timeout: 120_000,
      });
      let warning: Described | undefined;
      // A bookkeeping failure must not pretend the external push failed or retry that push.
      const record = recordPublished(job.root, repository.branch, committed).pipe(
        Effect.match({ onSuccess: () => undefined, onFailure: () => described('error.publish.localStatusStale') }),
      );
      run.runningOwnCode();
      run.sending('github');
      yield* refused(
        run.attempt(push, {
          landed: remoteHolds(job.root, repository, repository.branch, committed),
          confirmed: () =>
            Effect.sync(() => run.parts.add('github')).pipe(
              Effect.andThen(record),
              Effect.flatMap((stale) => {
                warning = stale;
                return pushed(stale);
              }),
            ),
        }),
      );
      return { warning };
    });
  }

  private deploy(job: PublishJob, snapshot: PublishSnapshot, run: PublishRun): Effect.Effect<void, PublishJobFailure> {
    return Effect.gen({ self: this }, function* () {
      const repository = job.plan.repository;
      if (job.config.afterPublish.length > 0) {
        run.owesAfterScripts();
      }
      if (repository !== undefined) {
        yield* requireMessage(job.root, snapshot, job.message).pipe(Effect.mapError((failure) => jobFailed(failure.problem)));
      }
      this.showStep(runningState(buildStep(job.config), 1, 5));
      yield* buildSnapshot(job, snapshot, run);
      if (repository !== undefined) {
        const pushed = yield* this.push(job, snapshot, repository, run, (warning) =>
          Effect.sync(() => (warning === undefined ? undefined : run.fail(warning))),
        );
        if (pushed.warning !== undefined) {
          return;
        }
      }
      this.showStep(runningState(deployStep(job.config), 3, 5));
      const after = job.config.afterPublish;
      // Said as soon as nothing is left to do, so a stop that arrives afterwards does not call a finished publish stopped.
      const finish = Effect.sync(() => run.decide(doneState(run)));
      const watch = run.watch(() => run.sending('hosting'));
      yield* run.attempt(this.runDeployment(job, snapshot.root, run, watch), {
        confirmed: () =>
          Effect.suspend(() => {
            run.parts.add('hosting');
            const push = run.parts.has('github') ? 'pushed' : 'not-pushed';
            return recordCompletedDeployment(job, snapshot, push).pipe(Effect.andThen(after.length === 0 ? finish : Effect.void));
          }),
      });
      this.showStep(runningState(described('publish.status.step.afterScripts'), 4, 5));
      if (after.length === 0) {
        return;
      }
      const scripts = publishScripts(snapshot.root, after, productionEnvironment(job.target), [], run.afterScriptsWatch());
      yield* run.attempt(scripts.pipe(Effect.mapError((failure) => jobFailed(failure.problem))), {
        confirmed: () => finish,
      });
    });
  }
}

function doneState(run: PublishRun): PublishOutcome {
  return { kind: 'done', ...run.completed(), ...run.handoff() };
}

/**
 * Webstudio's own described refusals keep their sentence. Anything else is said in one plain sentence: a fault's own text
 * can quote a command line, its output or an address, and so a token or a deploy link. The log has it, cleaned.
 */
function unexpectedProblem(error: unknown): Described {
  if (error instanceof DescribedError) {
    return error.problem;
  }
  return described('publish.error.unexpected');
}

/** The label the popup uses from its first moment. Settings that cannot be read are the job's own failure to report. */
function namedDestination(root: string, id: DestinationId): { readonly destination?: PublishedDestination } {
  try {
    const destination = findDestination(readPublishDestinations(root), id);
    return destination === undefined ? {} : { destination: published(destination) };
  } catch {
    return {};
  }
}

interface DeployLinkSender {
  /** Absent where nothing keeps links; a deploy link publish then refuses before doing anything. */
  readonly store: DeployLinkStore | undefined;
  readonly transport: DeployTransport;
}

function needsCheckout(config: PublishConfig): boolean {
  if (config.customHosting?.deploy !== 'link') {
    return true;
  }
  return config.beforePublish.length > 0 || config.afterPublish.length > 0;
}

function buildStep(config: PublishConfig): Described {
  return described(config.customHosting?.deploy === 'link' ? 'publish.status.preparing' : 'publish.status.step.runningHooks');
}

function deployStep(config: PublishConfig): Described {
  switch (config.customHosting?.deploy) {
    case 'script':
      return described('publish.status.step.deployScript');
    case 'link':
      return described('publish.status.step.deployLink');
    case 'github':
    case undefined:
      return described('publish.status.step.deployingTo', { provider: config.hosting.provider });
  }
}

/**
 * Remembers what the destination now has. A deploy link's host builds what is on GitHub, not what is on this
 * computer, so a request sent without a push is recorded only when GitHub already holds exactly these files.
 */
const recordCompletedDeployment = Effect.fnUntraced(function* (
  job: PublishJob,
  source: PublishSource,
  push: 'pushed' | 'not-pushed',
): Effect.fn.Return<void, PublishJobFailure> {
  if (job.config.customHosting?.deploy === 'link' && push === 'not-pushed') {
    if ((yield* publishedTree(job.root)) !== source.tree) {
      return;
    }
  }
  yield* keepReceipt(job.root, { version: 1, tree: source.tree, configuration: deploymentConfiguration(job.config) }).pipe(
    Effect.mapError((failure) => jobUnusable(failure.cause)),
  );
});

/** The files on this branch as GitHub last had them, from the tracking ref availability reads too. */
function publishedTree(root: string): Effect.Effect<string | undefined> {
  return publishGit(root, ['symbolic-ref', '--short', 'HEAD']).pipe(
    Effect.flatMap((branch) => publishGit(root, ['rev-parse', '--verify', `refs/remotes/origin/${branch.trim()}^{tree}`])),
    Effect.map((tree) => tree.trim()),
    Effect.orElseSucceed(() => undefined),
  );
}

function productionEnvironment(target: PublishTarget): Readonly<Record<string, string>> {
  return { WEBSTUDIO_PUBLISH_TARGET: target, WEBSTUDIO_PUBLISH_ENV: 'production' };
}

function runningState(step: Described, completed: number, total: number): DesktopPublishState {
  return {
    kind: 'running',
    step: step.message,
    ...(step.messageRef === undefined ? {} : { stepRef: step.messageRef }),
    progress: parseDesktopPublishProgress({ completed, total }),
  };
}

/** The project's folder as it really is on disk. */
function projectFolder(root: string): Effect.Effect<string, PublishJobFailure> {
  return Effect.tryPromise({ try: () => realpath(root), catch: jobUnusable });
}

const preparePublishJob = Effect.fnUntraced(function* (
  root: string,
  target: PublishTarget,
  message: string | undefined,
): Effect.fn.Return<PublishJob, PublishJobFailure> {
  const canonical = yield* projectFolder(root);
  // Settings are untrusted file input; parser failures belong to this boundary.
  const config = yield* Effect.try({ try: () => readPublishConfig(canonical), catch: jobUnusable });
  if (target === 'hosting') {
    if (config.githubWorkflow?.kind === 'pull-request') {
      return yield* jobFailed(described('error.publish.reviewHint'));
    }
    if (!deploysFromWebstudio(config)) {
      return yield* jobFailed(described(config.customHosting === undefined ? 'error.publish.chooseHosting' : 'publish.custom.autoDeploy'));
    }
    return { root: canonical, target, config, message, plan: { kind: 'hosting', repository: undefined } };
  }
  const repository = yield* preparePublishRepository(canonical, config);
  const kind = target === 'github' || !deploysFromWebstudio(config) || config.githubWorkflow?.kind === 'pull-request' ? 'github' : 'hosting';
  return { root: canonical, target, config, message, plan: { kind, repository } };
});

const preparePublishRepository = Effect.fnUntraced(function* (root: string, config: PublishConfig): Effect.fn.Return<PublishRepository, PublishJobFailure> {
  const remote = yield* publishingRemote(root, config).pipe(Effect.mapError((failure) => jobFailed(failure.problem)));
  const environment = yield* publishingEnvironment(root, config).pipe(Effect.mapError((failure) => jobFailed(failure.problem)));
  const branch = yield* publishGit(root, ['symbolic-ref', '--short', 'HEAD']).pipe(Effect.mapError(() => jobFailed(described('error.publish.chooseBranch'))));
  return { branch: branch.trim(), remote, environment };
});

const buildSnapshot = Effect.fnUntraced(function* (job: PublishJob, snapshot: PublishSnapshot, run: PublishRun): Effect.fn.Return<void, PublishJobFailure> {
  const scripts = (names: readonly string[], environment: Readonly<Record<string, string>>) =>
    run.local((watch) => publishScripts(snapshot.root, names, environment, [], watch).pipe(Effect.mapError((failure) => jobFailed(failure.problem))));
  yield* scripts(job.config.beforePublish, productionEnvironment(job.target));
  // The host behind a deploy link does its own build from GitHub.
  if (job.config.customHosting?.deploy !== 'link') {
    yield* scripts([job.config.buildScript], { WEBSTUDIO_PUBLISH_ENV: 'production' });
  }
});
