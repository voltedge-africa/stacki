// Goal: one place for the measurements every "no size limit" suite shares, so
// the numbers they print are comparable: how big the generated input is, how
// long an operation took, and the longest the event loop was blocked meanwhile.
// Method: `measureOperation` runs an async operation while Node's
// `monitorEventLoopDelay` histogram samples the loop every few milliseconds,
// then reports wall time and the largest delay seen. A slice that blocked for
// longer than the sampling period shows up as that delay, so an operation meant
// to yield proves it by keeping `lagMsMax` under a stated bound. Inputs are
// generated under os.tmpdir by each suite (never committed) and sized by
// `scaleMegabytes()`: WEBSTUDIO_SCALE_MB raises it for manual runs.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

/** Megabytes of the biggest generated input. Moderate by default so the gate stays fast. */
export function scaleMegabytes(): number {
  const raw = process.env['WEBSTUDIO_SCALE_MB'];
  if (raw === undefined || raw === '') {
    return 24;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error('WEBSTUDIO_SCALE_MB must be a number of megabytes, at least 1');
  }
  return parsed;
}

// The bound is relative, not absolute: 250 ms on the reference machine (the maintainer's Mac,
// where the calibration below takes CALIBRATION_REFERENCE_MS), scaled by how much slower this
// process runs the same fixed workload, measured once per process. A loaded shared CI runner is
// then held to the same standard as the Mac instead of failing on 278 ms against 250 (1.4.7,
// astroEditorScale on macOS). The factor never goes below 1 (the bound is never stricter than
// before) and is capped at 4: an operation that does not yield at all blocks for seconds and still
// fails everywhere.
export const LAG_LIMITS = {
  lagMsReference: 250,
  calibrationReferenceMs: 15,
  calibrationRuns: 7,
  factorMax: 4,
} as const satisfies Record<string, number>;

/** A fixed CPU workload like a slice of grammar work: regular expressions and JSON over markup. */
export function calibrationWorkload(): number {
  let text = '';
  for (let index = 0; index < 4000; index += 1) {
    text += `<p class="row-${index}" data-index={${index}}>{title} item ${index}</p>\n`;
  }
  let count = 0;
  for (let pass = 0; pass < 18; pass += 1) {
    for (const match of text.matchAll(/<(\w+)\s+class="([^"]*)"[^>]*>/g)) {
      count += (match[2] ?? '').length;
    }
    const rows: unknown = JSON.parse(JSON.stringify(text.split('\n').map((line, index) => ({ line, index }))));
    count += Array.isArray(rows) ? rows.length : 0;
  }
  return count;
}

/** How much slower than the reference this process runs the workload: the median of several runs. */
export function measureSpeedFactor(time: () => number = () => performance.now()): number {
  calibrationWorkload();
  const durations: number[] = [];
  for (let run = 0; run < LAG_LIMITS.calibrationRuns; run += 1) {
    const started = time();
    calibrationWorkload();
    durations.push(time() - started);
  }
  durations.sort((left, right) => left - right);
  const median = durations[Math.floor(durations.length / 2)] ?? LAG_LIMITS.calibrationReferenceMs;
  return speedFactorFor(median);
}

/** The factor for one measured calibration time, clamped to [1, factorMax]. */
export function speedFactorFor(calibrationMs: number): number {
  if (!Number.isFinite(calibrationMs) || calibrationMs <= 0) {
    throw new Error('speedFactorFor: the calibration time is a positive number of milliseconds');
  }
  return Math.min(LAG_LIMITS.factorMax, Math.max(1, calibrationMs / LAG_LIMITS.calibrationReferenceMs));
}

let speedFactorCached: number | undefined;

/** Longest event-loop block, in milliseconds, an operation meant to yield may show. WEBSTUDIO_SCALE_LAG_MS overrides it. */
export function lagMsBound(): number {
  const raw = process.env['WEBSTUDIO_SCALE_LAG_MS'];
  if (raw === undefined || raw === '') {
    speedFactorCached ??= measureSpeedFactor();
    const bound = Math.round(LAG_LIMITS.lagMsReference * speedFactorCached);
    console.log(`SCALE lag bound ${bound} ms (speed factor ${speedFactorCached.toFixed(2)} against the reference machine)`);
    return bound;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error('WEBSTUDIO_SCALE_LAG_MS must be a number of milliseconds, at least 1');
  }
  return parsed;
}

export interface ScaleMeasurement<T> {
  readonly value: T;
  readonly wallMs: number;
  /** The longest the event loop was blocked while the operation ran. */
  readonly lagMsMax: number;
}

const SAMPLE_PERIOD_MS = 5;

/**
 * Run `operation`, print one line of numbers under `label`, and return them.
 * The printed line is the record the report quotes: `SCALE <label> ...`.
 */
export async function measureOperation<T>(label: string, detail: string, operation: () => Promise<T>): Promise<ScaleMeasurement<T>> {
  const histogram = monitorEventLoopDelay({ resolution: SAMPLE_PERIOD_MS });
  histogram.enable();
  // Let the monitor's first timer arm so the setup above is not counted.
  await new Promise<void>((resolve) => setTimeout(resolve, SAMPLE_PERIOD_MS * 2));
  const started = performance.now();
  try {
    const value = await operation();
    const wallMs = performance.now() - started;
    // The monitor reports delay beyond its resolution; the nanosecond max is the worst single block.
    const lagMsMax = Math.max(0, histogram.max / 1e6 - SAMPLE_PERIOD_MS);
    console.log(`SCALE ${label} ${detail} wallMs=${Math.round(wallMs)} lagMsMax=${Math.round(lagMsMax)}`);
    return { value, wallMs, lagMsMax };
  } finally {
    histogram.disable();
  }
}

/** A deterministic pseudo-random sequence, so a failing size reproduces. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export const GROWTH_LIMITS = {
  /** Timings per size; the best of them is kept, so one pause (a collection, a scheduler slice) does not decide. */
  runs: 5,
  runsMax: 50,
} as const satisfies Record<string, number>;

/**
 * How much longer the `large` input takes than the `small` one: the best of several timings at each size, taken
 * alternately in the same run, so a machine that is slow (or busy) for both cancels out. For inputs `k` times
 * apart, linear work reads about `k` and quadratic work `k²`; a test asserts a bound between the two (for 8x the
 * input, under 24 against 64), which holds on any machine because it compares the machine with itself.
 */
// Processor time this process has used, not time on the clock: on a busy machine a run that is paused for other
// work would otherwise look slow, and the ratio of two runs would say nothing about the code (the full gate saw
// "8x the text took 42x as long" from a linear reader while other suites held every core). The whole process is
// read because the per-thread reading needs a newer Node than the oldest this repository supports.
function cpuMs(): number {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
}

/** Processor time the small size must span before its timing means anything: about fifty clock ticks. */
const CPU_SPAN_MS = 50;

/** Doublings tried before giving up on spanning the clock: a million repeats of even the quickest work. */
const REPEAT_DOUBLINGS_MAX = 20;

// How many times `work` must run to use `spanMs` of processor time.
function repeatsToSpan(spanMs: number, work: () => void): number {
  let repeats = 1;
  for (let doubling = 0; doubling < REPEAT_DOUBLINGS_MAX; doubling += 1) {
    const started = cpuMs();
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      work();
    }
    if (cpuMs() - started >= spanMs) {
      return repeats;
    }
    repeats *= 2;
  }
  return repeats;
}

export function timeGrowth(work: { readonly small: () => void; readonly large: () => void; readonly runs?: number }): number {
  const { small, large, runs = GROWTH_LIMITS.runs } = work;
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > GROWTH_LIMITS.runsMax) {
    throw new Error(`Assertion failed: timeGrowth takes 1 to ${GROWTH_LIMITS.runsMax} runs`);
  }
  // A first pass of each warms the compiler, so neither size is timed cold.
  small();
  large();
  // The processor clock ticks about once a millisecond, so work quicker than that reads as zero. Both sizes are
  // repeated the same number of times, enough for the small one to span many ticks; the ratio is unchanged.
  const repeats = repeatsToSpan(CPU_SPAN_MS, small);
  const timed = (work: () => void): number => {
    const started = cpuMs();
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      work();
    }
    return cpuMs() - started;
  };
  let smallMs = Number.POSITIVE_INFINITY;
  let largeMs = Number.POSITIVE_INFINITY;
  for (let run = 0; run < runs; run += 1) {
    smallMs = Math.min(smallMs, timed(small));
    largeMs = Math.min(largeMs, timed(large));
  }
  // A floor of a microsecond keeps a run too quick to time from dividing by zero.
  return largeMs / Math.max(smallMs, 0.001);
}
