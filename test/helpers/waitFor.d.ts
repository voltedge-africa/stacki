// What a TypeScript suite uses of the bounded waits (waitFor.js).
export interface WaitOptions<T> {
  readonly what: string;
  readonly read: () => T | Promise<T>;
  readonly until: (value: T) => boolean;
  readonly pollCountMax?: number;
  readonly pollIntervalMs?: number;
}

/** The last value observed, and whether `until` held for it within the polls. */
export interface PollOutcome<T> {
  readonly kind: 'reached' | 'timedOut';
  readonly value: T;
  readonly pollCount: number;
}

/** A page expression that resolves once the browser has drawn two more frames. */
export const FRAMES_DRAWN_EXPRESSION: string;
/** A page expression that resolves once no finite animation or transition is running. */
export const MOTION_SETTLED_EXPRESSION: string;

export function pollUntil<T>(options: WaitOptions<T>): Promise<PollOutcome<T>>;
export function waitFor<T>(options: WaitOptions<T>): Promise<T>;
export function waitForSteady<T>(options: WaitOptions<T> & { readonly steadyPollCount?: number; readonly now?: () => number }): Promise<T>;

declare const waits: {
  readonly waitFor: <T>(options: WaitOptions<T>) => Promise<T>;
};

export default waits;
