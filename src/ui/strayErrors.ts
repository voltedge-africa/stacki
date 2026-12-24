// The last net: an error nothing caught, or a promise nobody handled, would otherwise leave a button that did nothing and no word
// about why. It is logged and said once. This only reports: nothing is caught into a value or marked handled, so an assertion still
// fails as loudly as before.
import { toRecord } from '../../shared/core/record';
import { failureText } from '../lib/failureText';
import { screenTranslate } from '../lib/i18n/translateErrorText';
import { reportActionToast } from './errorNotices';

/** One toast per burst: a fault in a loop or a repeating timer throws far faster than a person can read. */
export const STRAY_ERROR_QUIET_MS = 10_000;
const STRAY_ERROR_KEY = 'stray-error';

// Not faults: a resize observer that settles on the next frame, a script of another origin that says nothing, and a cancelled request.
const HARMLESS = /^ResizeObserver loop|^Script error\.?$/;

export function watchStrayErrors(target: EventTarget, now: () => number = Date.now): () => void {
  let quietUntil = 0;
  const report = (problem: unknown): void => {
    const record = toRecord(problem);
    if (record?.['name'] === 'AbortError') {
      return;
    }
    const detail = failureText(problem);
    if (HARMLESS.test(detail)) {
      return;
    }
    console.error('[stray error]', problem);
    const time = now();
    if (time < quietUntil) {
      return;
    }
    quietUntil = time + STRAY_ERROR_QUIET_MS;
    reportActionToast(screenTranslate('workspace.notifications.unexpected', { message: detail }), 'error', [], { key: STRAY_ERROR_KEY });
  };
  const failed = (event: Event): void => report(Reflect.get(event, 'error') ?? Reflect.get(event, 'message'));
  const rejected = (event: Event): void => report(Reflect.get(event, 'reason'));
  target.addEventListener('error', failed);
  target.addEventListener('unhandledrejection', rejected);
  return () => {
    target.removeEventListener('error', failed);
    target.removeEventListener('unhandledrejection', rejected);
  };
}
