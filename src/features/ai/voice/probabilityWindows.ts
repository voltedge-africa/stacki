// The voice detector's answers of one session, by window: what both detectors keep (the page's worker and the
// server's process), so the session reads them one way.
import { DICTATION_LIMITS } from '../../../../shared/properties/voice/dictationLimits';
import { VAD_WINDOW_SAMPLES } from '../../../../shared/properties/voice/vadWorkerProtocol';

/** Windows kept at most: the 30 s decode window and a second of margin. */
const VAD_WINDOWS_MAX = Math.ceil((DICTATION_LIMITS.windowMsMax + 1_000) / ((VAD_WINDOW_SAMPLES * 1000) / DICTATION_LIMITS.sampleRateHz));

export interface ProbabilityWindows {
  readonly read: () => { readonly values: readonly number[]; readonly windowBase: number };
  /** `values` are the probabilities from session window `windowIndex` on. */
  readonly add: (windowIndex: number, values: ArrayLike<number>) => void;
  /** Forgets the windows before `windowIndex` (the audio before them has left the buffer). */
  readonly forget: (windowIndex: number) => void;
  readonly clear: () => void;
}

export function probabilityWindows(): ProbabilityWindows {
  let values: number[] = [];
  let windowBase = 0;
  return {
    read: () => ({ values, windowBase }),
    add: (windowIndex, added) => {
      const at = windowIndex - windowBase;
      for (let index = 0; index < added.length; index += 1) {
        values[at + index] = added[index] ?? 0;
      }
      if (values.length > VAD_WINDOWS_MAX) {
        const extra = values.length - VAD_WINDOWS_MAX;
        values = values.slice(extra);
        windowBase += extra;
      }
    },
    forget: (windowIndex) => {
      const drop = windowIndex - windowBase;
      if (drop > 0) {
        values = values.slice(drop);
        windowBase = windowIndex;
      }
    },
    clear: () => {
      values = [];
      windowBase = 0;
    },
  };
}
