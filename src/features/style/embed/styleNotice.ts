// What the Style panel says when it refuses or loses an edit. The panel keeps no status line, so these are toasts: an edit that
// silently did nothing reads as a broken control. Worded at the moment of the call, so callbacks need no translator in their deps.
import type { MessageParams } from '../../../../shared/core/i18n/catalog';
import type { MessageKey } from '../../../lib/i18n/localeContext';
import { screenTranslate } from '../../../lib/i18n/translateErrorText';
import { reportActionToast, reportErrorToast } from '../../../ui/errorNotices';

export function reportStyleProblem(key: MessageKey, params?: MessageParams): void {
  reportErrorToast(screenTranslate(key, params));
}

/** Not a failure: the edit is kept and written later, which the person has to know to make sense of the canvas. */
export function reportStyleNote(key: MessageKey): void {
  reportActionToast(screenTranslate(key), 'info', []);
}
