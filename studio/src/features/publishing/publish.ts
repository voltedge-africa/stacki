import { gitWorkspaceBusy } from '../history/gitWorkspaceLease';
import { managedHostingFromEnvironment, managedPublishConfig } from './managedHosting';
import { deploysFromWebstudio, parsePublishSource, type PublishConfig, type PublishTarget } from '../../../vendor/webstudio/shared/properties/publishConfig';
import { Effect } from 'effect';
import { deployToHosting, publishScripts, runPublishScripts } from '../../../vendor/webstudio/electron/project/publishCommands';
import { readMetadataSource } from '../settings/projectMetadata';
import { deploymentFromEnvironment } from './deployment';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { GitHubRepository, type RepositoryAccess } from '../github/github';
import { RemoteRepository } from '../github/remoteRepository';
import type { PublishReceipt } from '../github/nativePublish';
import { NativeRepository } from '../github/nativeRepository';
import { captureSource, type PublishedFile } from './publishSource';
import { hostingSnapshot } from './publishHostingSnapshot';
import { attempt, publishFailure, PublishFailure, published, studioRefused, studioResult, toResult, type StudioFailure } from './publishFailure';
import { record, string } from '../../shared/validation';
import { ok } from '../../../vendor/webstudio/shared/core/result';
import { SerialQueue } from '../../shared/serialQueue';
import type { ReviewReceipt } from '../../../vendor/webstudio/shared/properties/publishReview';
import type { MessageRef } from '../../../vendor/webstudio/shared/core/i18n/messageReference';
import { described, type Described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';
import type { GitHubFollow } from '../history/gitWorkspaceActions';
import type { PublishAction } from '../../../vendor/webstudio/shared/properties/projectRoles';

export type PublishStage = 'preparing' | 'building' | 'committing' | 'cleanup' | 'deploying';
export type PublishState =
  | ({ readonly kind: 'review-open'; readonly id: string } & ReviewReceipt)
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'building';
      readonly id: string;
      readonly stage?: PublishStage;
      readonly deployment?: 'pending';
    }
  | {
      readonly kind: 'committed';
      readonly id: string;
      readonly sha: string;
      readonly url: string;
      readonly cleanupWarning?: string;
      readonly cleanupWarningRef?: MessageRef | undefined;
      readonly github?: 'skipped';
      readonly deployment?: 'live' | 'pending';
      readonly custom?: 'github' | 'script';
    }
  | { readonly kind: 'failed'; readonly id: string; readonly message: string; readonly messageRef?: MessageRef | undefined };
export class Publisher {
  private current: PublishState = { kind: 'idle' };
  private readonly listeners = new Set<(state: PublishState) => void>();
  get state() {
    return this.current;
  }
  set state(state: PublishState) {
    this.current = state;
    for (const listener of this.listeners) {
      listener(state);
    }
  }
  subscribe(listener: (state: PublishState) => void) {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }
  private running = false;
  constructor(
    readonly root: string,
    readonly github: RepositoryAccess | undefined,
    readonly coordinator = new SerialQueue(),
    readonly build: (root: string) => Promise<void> = runBuild,
    readonly cleanup?: (files: readonly PublishedFile[], sha: string) => Promise<{ readonly warning?: string }>,
    readonly deploy: ((sha: string) => Promise<'live' | 'pending'>) | undefined = deploymentFromEnvironment(),
    readonly refresh?: () => Promise<unknown>,
    readonly persistDraft?: () => Promise<void>,
    readonly managedHosting = managedHostingFromEnvironment(),
    /** Take GitHub's new commits into the draft first, when they leave its changes alone (gitWorkspaceFollow.ts). */
    readonly follow?: () => Promise<GitHubFollow>,
  ) {}
  /** Who asked for the running publish, when they are not a GitHub person: named in its commit message (publishAttribution.ts). */
  private editor: string | undefined;
  /** `review` when the running publish was asked for by a role that may only send for review (projectRoles.ts publishAction). */
  private action: PublishAction = 'publish';
  start(target: PublishTarget = 'all', editor?: string, action: PublishAction = 'publish'): PublishState {
    if (!this.github && target !== 'hosting') {
      throw new Error('Configure the GitHub App and repository before publishing.');
    }
    if (!this.running) {
      // Respond before building. The browser polls this job instead of holding
      // one request open through a build, GitHub commit, and storage cleanup.
      this.editor = editor;
      this.action = action;
      void this.publish(target).catch((error: unknown) => {
        queueMicrotask(() => {
          throw error;
        });
      });
    }
    return this.state;
  }
  async publish(target: PublishTarget = 'all'): Promise<PublishState> {
    if (!this.github && target !== 'hosting') {
      throw new Error('Configure the GitHub App and repository before publishing.');
    }
    if (gitWorkspaceBusy(this.root)) {
      throw new PublishFailure(described('publish.studio.error.gitBusy'));
    }
    if (this.running) {
      throw new Error('A publish is already running');
    }
    this.running = true;
    return Effect.runPromise(this.publication(target));
  }
  /** One publish job. A refusal ends in the failed state; anything else is a fault and rejects. */
  private publication(target: PublishTarget): Effect.Effect<PublishState> {
    return Effect.suspend(() => {
      const id = randomUUID();
      const progress = {
        kind: 'building' as const,
        id,
        ...(this.deploy ? { deployment: 'pending' as const } : {}),
      };
      this.state = { ...progress, stage: 'preparing' };
      const temporary = path.join(tmpdir(), 'astro-studio-publish-' + id);
      let savedToGitHub = false;
      const saved = () => {
        savedToGitHub = true;
      };
      const failed = (failure: StudioFailure) =>
        Effect.sync(() => {
          // After a GitHub save, the earlier failure's English text travels as a parameter: a composite cannot reuse its reference.
          const { message, messageRef } = savedToGitHub
            ? described('publish.studio.error.savedThenFailed', { message: failure.problem.message })
            : failure.problem;
          this.state = { kind: 'failed', id, message, ...(messageRef === undefined ? {} : { messageRef }) };
          return this.state;
        });
      return this.steps(target, temporary, progress, saved).pipe(Effect.catchTag('StudioFailure', failed), Effect.ensuring(this.finish(temporary)));
    });
  }
  private finish(temporary: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.running = false;
      return attempt(() => rm(temporary, { recursive: true, force: true })).pipe(
        Effect.catch(() => Effect.sync(() => console.error('Publish temporary directory cleanup failed.'))),
      );
    });
  }
  private steps(target: PublishTarget, temporary: string, progress: Progress, saved: () => void): Effect.Effect<PublishState, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      const snapshot = path.join(temporary, 'site');
      const storedConfig = yield* attempt(() => readMetadataSource(this.root, 'publish').then((stored) => parsePublishSource(stored.source)));
      const managed = this.deploy ? this.managedHosting : undefined;
      const config = yield* refusing(async () => managedPublishConfig(storedConfig, target, managed));
      if (target !== 'github' && config.customHosting?.deploy === 'link' && config.githubWorkflow?.kind !== 'pull-request') {
        // Refused before anything is built or committed: Studio keeps no deploy links.
        return yield* refused(described('publish.custom.link.studio'));
      }
      if (config.githubWorkflow?.kind === 'pull-request' || this.action === 'review') {
        // A review always goes to GitHub; only a publisher who asked for a deploy alone is told it cannot happen here.
        if (target === 'hosting' && this.action === 'publish') {
          return yield* refused(described('error.publish.reviewHint'));
        }
        return yield* this.submitReview(temporary, progress);
      }
      if (target !== 'hosting' && (yield* this.followBeforePublish()) === 'review') {
        // Someone changed the same content on GitHub meanwhile. Publishing over it would lose one side, so the change
        // goes to review instead: nothing is discarded, and the repository's maintainers are told by GitHub itself.
        return yield* this.submitReview(temporary, progress);
      }
      if (target === 'hosting') {
        return yield* this.publishHosting(snapshot, progress, config);
      }
      const { files, result } = yield* this.buildAndCommit(snapshot, progress, config, target);
      saved();
      return yield* this.completePublish(snapshot, progress, config, target, files, result);
    });
  }
  private completePublish(
    snapshot: string,
    progress: Progress,
    config: PublishConfig,
    target: PublishTarget,
    files: readonly PublishedFile[],
    result: PublishReceipt,
  ): Effect.Effect<PublishState, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      this.state = { ...progress, stage: 'cleanup' };
      const github = this.github;
      if (github) {
        yield* attempt(() => github.acceptBase(result.sha));
      }
      yield* attempt(() => writeFile(path.join(this.root, '.webstudio/studio/state/github-base.json'), JSON.stringify({ sha: result.sha })));
      const cleanupWarning = yield* this.cleanPublishedAssets(files, result.sha);
      const deployment =
        target === 'github'
          ? undefined
          : deploysFromWebstudio(config)
            ? yield* this.deployConfigured(snapshot, progress, config, target)
            : this.deploy
              ? yield* this.confirmDeployment(result.sha, progress)
              : undefined;
      if (target !== 'github' && deploysFromWebstudio(config)) {
        yield* afterPublish(snapshot, config, target, { hostingComplete: deployment === 'live' });
      }
      this.state = {
        kind: 'committed',
        id: progress.id,
        ...result,
        ...(cleanupWarning
          ? { cleanupWarning: cleanupWarning.message, ...(cleanupWarning.messageRef === undefined ? {} : { cleanupWarningRef: cleanupWarning.messageRef }) }
          : {}),
        ...(deployment ? { deployment } : {}),
        ...customHandoff(config, target),
      };
      return this.state;
    });
  }
  // The draft's witnessed baseline on GitHub, read while the coordinator holds edits.
  private async baseline(invalid: string): Promise<string> {
    return published(
      await readFile(path.join(this.root, '.webstudio/studio/state/github-base.json'), 'utf8')
        .then((body) => {
          const stored: unknown = JSON.parse(body);
          const sha = string(record(stored)['sha'], 40);
          if (!/^[a-f0-9]{40}$/.test(sha)) {
            throw new Error(invalid);
          }
          return sha;
        })
        .then(ok, publishFailure),
    );
  }
  private submitReview(temporary: string, progress: Progress): Effect.Effect<PublishState, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      const github = this.github;
      if (!github?.review) {
        return yield* refused(described('publish.studio.error.noReview'));
      }
      const review = github.review.bind(github);
      const refresh = this.refresh;
      if (refresh) {
        yield* attempt(() => refresh());
      }
      // A review never waits for anyone to pull: when GitHub changed the same files, the request is opened on the draft's
      // own base and GitHub shows the reviewer what to reconcile. Nothing the person wrote is held back or discarded.
      const follow = this.follow;
      const followed = follow ? yield* attempt(() => follow()) : undefined;
      const behind = followed?.kind === 'overlap' || followed?.kind === 'refused' ? 'allowed' : 'refused';
      const captured = yield* refusing(() =>
        this.coordinator.run(async () => {
          await this.persistDraft?.();
          const expectedHead = await this.baseline('Invalid review baseline.');
          return { expectedHead, source: published(await toResult(captureSource(this.root, temporary))) };
        }),
      );
      this.state = { ...progress, stage: 'committing' };
      const receipt = yield* studioResult(yield* refusing(() => review(captured.source, captured.expectedHead, { behind })));
      this.state = { kind: 'review-open', id: progress.id, ...receipt };
      return this.state;
    });
  }
  private buildAndCommit(snapshot: string, progress: Progress, config: PublishConfig, target: PublishTarget) {
    return Effect.gen({ self: this }, function* () {
      const github = this.github;
      if (!github) {
        throw new Error('GitHub is not configured');
      }
      const refresh = this.refresh;
      for (let attemptIndex = 0; attemptIndex < 3; attemptIndex++) {
        this.state = { ...progress, stage: 'preparing' };
        if (refresh) {
          yield* attempt(() => refresh());
        }
        if (attemptIndex > 0 && (yield* this.followBeforePublish()) === 'review') {
          // GitHub moved again between following it and committing, this time onto the same content.
          return yield* refused(described('publish.studio.error.githubOverlap'));
        }
        const hosted = target !== 'github' && deploysFromWebstudio(config);
        const { source, expectedHead } = yield* refusing(() =>
          this.coordinator.run(async () => {
            await this.persistDraft?.();
            const expectedHead = await this.baseline('Invalid publish baseline.');
            if (hosted) {
              published(await toResult(hostingSnapshot(this.root, snapshot)));
            }
            const sourceRoot = hosted ? snapshot : this.root;
            const captured = published(await toResult(captureSource(sourceRoot, path.dirname(snapshot), { assetRoot: this.root })));
            return { source: { ...captured, editor: this.editor }, expectedHead };
          }),
        );
        if (hosted) {
          this.state = { ...progress, stage: 'building' };
          yield* scripts(snapshot, config.beforePublish, productionEnvironment(target));
          yield* this.buildSite(snapshot, config);
        }
        this.state = { ...progress, stage: 'committing' };
        const result = yield* refusing(() => github.commit(source, expectedHead));
        if (result.ok) {
          return { files: source.files, result: result.value };
        }
        // GitHub moved between following it and committing: follow it again, a bounded number of times.
        const changed = result.error.code === 'github_changed' || result.error.messageRef?.key === 'git.studio.githubChanged';
        if (!changed || (!this.refresh && !this.follow) || attemptIndex === 2) {
          yield* studioResult(result);
        }
        yield* attempt(() => rm(path.dirname(snapshot), { recursive: true, force: true }));
      }
      return yield* refused(described('publish.studio.error.tooFast'));
    });
  }
  private buildSite(snapshot: string, config: PublishConfig): Effect.Effect<void, StudioFailure> {
    return config.buildScript === 'build' ? attempt(() => this.build(snapshot)) : scripts(snapshot, [config.buildScript]);
  }
  /** Follow GitHub before a direct publish: `review` when it cannot be taken in without choosing between two changes. */
  private followBeforePublish(): Effect.Effect<'publish' | 'review', StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      const follow = this.follow;
      if (!follow) {
        return 'publish';
      }
      const followed = yield* attempt(() => follow());
      switch (followed.kind) {
        case 'current':
        case 'pulled':
          return 'publish';
        case 'overlap':
        case 'refused':
          if (this.github?.review === undefined) {
            return yield* refused(described('publish.studio.error.githubOverlap'));
          }
          return 'review';
        default: {
          const unknown: never = followed;
          return unknown;
        }
      }
    });
  }
  private deployConfigured(snapshot: string, progress: Progress, config: PublishConfig, target: PublishTarget): Effect.Effect<'live', StudioFailure> {
    return Effect.suspend(() => {
      this.state = { ...progress, stage: 'deploying', deployment: 'pending' };
      return deployToHosting(snapshot, config, productionEnvironment(target)).pipe(
        Effect.catch((failure) => ('problem' in failure ? refused(failure.problem) : studioResult<never>(publishFailure(failure.cause)))),
        Effect.as('live' as const),
      );
    });
  }
  private publishHosting(snapshot: string, progress: Progress, config: PublishConfig): Effect.Effect<PublishState, StudioFailure> {
    return Effect.gen({ self: this }, function* () {
      if (!deploysFromWebstudio(config)) {
        return yield* refused(described(config.customHosting === undefined ? 'error.publish.chooseHosting' : 'publish.custom.autoDeploy'));
      }
      yield* refusing(() =>
        this.coordinator.run(async () => {
          await this.persistDraft?.();
          published(await toResult(hostingSnapshot(this.root, snapshot)));
        }),
      );
      this.state = { ...progress, stage: 'building', deployment: 'pending' };
      yield* scripts(snapshot, config.beforePublish, productionEnvironment('hosting'));
      yield* this.buildSite(snapshot, config);
      yield* this.deployConfigured(snapshot, progress, config, 'hosting');
      yield* afterPublish(snapshot, config, 'hosting', { hostingComplete: true });
      this.state = {
        kind: 'committed',
        id: progress.id,
        sha: '',
        url: '',
        github: 'skipped',
        deployment: 'live',
        ...customHandoff(config, 'hosting'),
      };
      return this.state;
    });
  }
  private confirmDeployment(sha: string, progress: Progress): Effect.Effect<'live' | 'pending'> {
    return Effect.suspend(() => {
      this.state = { ...progress, stage: 'deploying' };
      return attempt(async () => (await this.deploy?.(sha)) ?? ('pending' as const)).pipe(Effect.orElseSucceed(() => 'pending' as const));
    });
  }
  private cleanPublishedAssets(files: readonly PublishedFile[], sha: string): Effect.Effect<Described | undefined> {
    return attempt(async () => {
      const warning = (await this.cleanup?.(files, sha))?.warning;
      // The storage cleanup writes its own sentence (already in the server's language), so it has no reference here.
      return warning === undefined ? undefined : { message: warning };
    }).pipe(Effect.orElseSucceed(() => described('publish.studio.error.cleanupRetry')));
  }
}

type Progress = Extract<PublishState, { kind: 'building' }>;

/** A publish refused, with the sentence the popup shows. */
function refused(problem: Pick<Described, 'message' | 'messageRef'>): Effect.Effect<never, StudioFailure> {
  return studioRefused({ code: 'publish', message: problem.message, messageRef: problem.messageRef });
}

// A Promise or plain step refuses by throwing `PublishFailure` (the managed hosting rules, work on the coordinator's
// queue, the repository access); anything else it throws is a fault.
function refusing<Value>(work: () => Promise<Value>): Effect.Effect<Value, StudioFailure> {
  return Effect.tryPromise({ try: work, catch: (error: unknown) => error }).pipe(
    Effect.catch((error) => (error instanceof PublishFailure ? refused(error.problem) : Effect.die(error))),
  );
}

function scripts(root: string, names: readonly string[], environment: Readonly<Record<string, string>> = {}): Effect.Effect<void, StudioFailure> {
  return publishScripts(root, names, environment).pipe(Effect.catch((failure) => refused(failure.problem)));
}

function productionEnvironment(target: PublishTarget): Readonly<Record<string, string>> {
  return { WEBSTUDIO_PUBLISH_TARGET: target, WEBSTUDIO_PUBLISH_ENV: 'production' };
}

/** For a custom host: how far Studio saw the publish go, so nothing says the site is live. */
function customHandoff(config: PublishConfig, target: PublishTarget): { readonly custom?: 'github' | 'script' } {
  if (config.customHosting === undefined) {
    return {};
  }
  return { custom: target !== 'github' && config.customHosting.deploy === 'script' ? 'script' : 'github' };
}

export async function runBuild(root: string): Promise<void> {
  // A bounded child heap leaves room for the preview and Git on the standard-2 container.
  await runPublishScripts(root, ['build'], { NODE_OPTIONS: '--max-old-space-size=2048', WEBSTUDIO_PUBLISH_ENV: 'production' });
}
export function githubFromEnvironment(root?: string) {
  const backend = process.env['STUDIO_BACKEND_URL'];
  const token = process.env['STUDIO_CONTAINER_TOKEN'];
  if (backend && token) {
    return new NativeRepository(new RemoteRepository(backend, token, root), root);
  }
  const appId = process.env['GITHUB_APP_ID'];
  const installationId = process.env['GITHUB_INSTALLATION_ID'];
  const privateKey = process.env['GITHUB_PRIVATE_KEY'];
  const repository = process.env['GITHUB_REPOSITORY'];
  if (!appId || !installationId || !privateKey || !repository) {
    return undefined;
  }
  return new NativeRepository(
    new GitHubRepository({
      appId,
      installationId,
      privateKey,
      repository,
      branch: process.env['GITHUB_BRANCH'] ?? 'main',
    }),
    root,
  );
}

function afterPublish(
  snapshot: string,
  config: PublishConfig,
  target: PublishTarget,
  options: { readonly hostingComplete: boolean },
): Effect.Effect<void, StudioFailure> {
  return publishScripts(snapshot, config.afterPublish, productionEnvironment(target)).pipe(
    Effect.catch(({ problem }) => {
      // The completed-hosting note is a sentence of its own around the failure text, which is English as received.
      const done = config.customHosting === undefined ? 'publish.studio.error.hostingDoneThen' : 'publish.custom.scriptDoneThen';
      return refused(options.hostingComplete ? described(done, { message: problem.message }) : problem);
    }),
  );
}
