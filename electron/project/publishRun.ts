// One started publish: what it has confirmed, what is under way, and the way to stop it. Stop is the interruption of the
// run's fiber; this object is what survives it, so the answer can say what went out and what cannot be told.
//
// The rule every step here keeps: "nothing was sent" is said only when it is known. A step that reaches outside this
// computer is marked before it starts and cleared only once it is confirmed or has failed on its own.
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import type { AppError } from '../../shared/core/result';
import type { CustomDeploy } from '../../shared/properties/publishConfig';
import type { DesktopPublishState, PublishInterruption, PublishRunId } from '../../shared/properties/publishState';
import type { CommandWatch } from './publishCommands';
import { faultForLog } from './publishFaultLog';

export type Part = 'github' | 'hosting';

/** How a run that was not stopped ended. */
export type PublishOutcome = Extract<DesktopPublishState, { readonly kind: 'done' | 'failed' | 'review-open' }>;

type Problem = Pick<AppError, 'message' | 'messageRef'>;

export interface PublishStep<Value, Failure, Services> {
  /** Asked after a stop cut the step off: whether it happened anyway. Without it, it is not known to have. */
  readonly landed?: Effect.Effect<boolean, never, Services>;
  /** The bookkeeping of a step that happened, which a stop never cuts. The value is absent when only `landed` said so. */
  readonly confirmed: (value: Value | undefined) => Effect.Effect<void, Failure, Services>;
}

export class PublishRun {
  /** Filled as parts are confirmed. */
  readonly parts = new Set<Part>();
  /** A custom host's way of deploying, so every outcome says what was only handed over. */
  private custom: CustomDeploy | undefined;
  private readonly controller = new AbortController();
  private inFlight: PublishInterruption | undefined;
  private committed = false;
  private ownCode = false;
  private afterScripts: 'none' | 'due' | 'started' = 'none';
  private decided: PublishOutcome | undefined;

  constructor(
    readonly id: PublishRunId,
    /** A destination's failure is told under its name, with no word of what a host was handed. */
    private readonly flow: 'production' | 'destination',
    private readonly log: (message: string) => void,
  ) {}

  /** Aborted by `stop`: the run's fiber is interrupted on it. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** The outcome the work reached. It is published once the work's cleanup has run. */
  get outcome(): PublishOutcome | undefined {
    return this.decided;
  }

  /** The first outcome stands: nothing that happens afterwards undoes what was published or refused. */
  decide(outcome: PublishOutcome): void {
    this.decided ??= outcome;
  }

  /**
   * A step failed. Decided where it failed, not where the failure arrives: a stop that lands while the failure passes a
   * cleanup would otherwise replace it, and the error would be lost.
   */
  fail(problem: Problem): void {
    this.decide({
      kind: 'failed',
      message: problem.message,
      ...(problem.messageRef === undefined ? {} : { messageRef: problem.messageRef }),
      ...this.completed(),
      ...(this.flow === 'production' ? this.handoff() : {}),
    });
  }

  stop(): void {
    this.controller.abort();
  }

  handsTo(custom: CustomDeploy | undefined): void {
    this.custom = custom;
  }

  madeCommit(): void {
    this.committed = true;
  }

  /** A step whose effect outside this computer is unknown until it is confirmed is about to start. */
  sending(step: PublishInterruption): void {
    this.inFlight = step;
  }

  /** Code of the project's own is about to run, a script or a Git hook. What it sends is not Webstudio's to know. */
  runningOwnCode(): void {
    this.ownCode = true;
  }

  /** What a publish command is watched with: `started` marks what the step may send. */
  watch(started: () => void): CommandWatch {
    return {
      started: () => {
        this.runningOwnCode();
        started();
      },
      failed: (problem) => this.fail(problem),
    };
  }

  /**
   * Runs the hooks and the build, which are not meant to send anything. One that ended and left something holding its
   * output may have left it sending, and a stop cannot promise to end that: it is then reported as such.
   */
  local<Failure, Services>(scripts: (watch: CommandWatch) => Effect.Effect<void, Failure, Services>): Effect.Effect<void, Failure, Services> {
    const settled = () => {
      this.inFlight = undefined;
    };
    const exited = (exitCode: number | undefined) => {
      // Stop's own kill ends programs too; it never ends one cleanly, so only a clean end counts once Stop is asked.
      if (!this.signal.aborted || exitCode === 0) {
        this.sending('scripts');
      }
    };
    return scripts({ ...this.watch(settled), exited }).pipe(Effect.tap(() => Effect.sync(settled)));
  }

  /** After-publish scripts are to follow: a stop before they start says they did not run. */
  owesAfterScripts(): void {
    this.afterScripts = 'due';
  }

  afterScriptsWatch(): CommandWatch {
    return this.watch(() => {
      this.afterScripts = 'started';
      this.sending('afterScripts');
    });
  }

  completed(): { readonly github: boolean; readonly hosting: boolean } {
    return { github: this.parts.has('github'), hosting: this.parts.has('hosting') };
  }

  /** What a custom host was handed; absent for Webstudio's own providers. */
  handoff(): { readonly handoff?: CustomDeploy } {
    if (this.custom === undefined) {
      return {};
    }
    return { handoff: this.parts.has('hosting') ? this.custom : 'github' };
  }

  stopped(): Extract<DesktopPublishState, { readonly kind: 'stopped' }> {
    const completed = this.completed();
    // A commit that may have been pushed is not said to be only on this computer.
    const local = this.committed && !completed.github && this.inFlight !== 'github';
    const skipped = this.afterScripts === 'due' && this.parts.size > 0;
    return {
      kind: 'stopped',
      ...completed,
      ...(local ? { commit: 'local' } : {}),
      ...(this.inFlight === undefined ? {} : { interrupted: this.inFlight }),
      ...(this.ownCode ? { ownCode: 'started' } : {}),
      ...(skipped ? { skipped: 'afterScripts' } : {}),
      ...this.handoff(),
    };
  }

  /**
   * Runs a step that a stop may cut, and its bookkeeping that it may not. A stop that lands after the step happened
   * but before its bookkeeping waits for the bookkeeping.
   */
  attempt<Value, Failure, Services, ConfirmFailure extends { readonly problem: Problem }, ConfirmServices>(
    effect: Effect.Effect<Value, Failure, Services>,
    step: PublishStep<Value, ConfirmFailure, ConfirmServices>,
  ): Effect.Effect<Value, Failure | ConfirmFailure, Services | ConfirmServices> {
    const confirm = (value: Value | undefined) =>
      Effect.suspend(() => {
        this.inFlight = undefined;
        // The bookkeeping cannot be cut, so a stop waiting behind it would replace its failure.
        return step.confirmed(value).pipe(Effect.tapError((failure) => Effect.sync(() => this.fail(failure.problem))));
      });
    const afterStop = (step.landed ?? Effect.succeed(false)).pipe(
      Effect.flatMap((landed) => (landed ? confirm(undefined) : Effect.void)),
      // The stop stands whatever goes wrong here; the log has it.
      Effect.catchCause((cause) => Effect.sync(() => this.log(`[publish] after stopping: ${faultForLog(Cause.squash(cause))}`))),
    );
    return Effect.uninterruptibleMask((restore) =>
      restore(effect).pipe(
        Effect.onInterrupt(() => afterStop),
        // A step that failed on its own is explained by its failure.
        Effect.tapError(() => Effect.sync(() => (this.inFlight = undefined))),
        Effect.tap(confirm),
      ),
    );
  }
}
