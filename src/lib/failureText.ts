// The one place a failure of any shape becomes a sentence in the person's language. Failures reach the interface as thrown errors
// (often wrapped by Electron, with a message reference appended to their text), as `{ error, errorRef }` replies, as
// `{ message, messageRef }` problems or as plain text, and each call site that unpacked one by hand lost the reference.
import { splitReferencedMessage } from '../../shared/core/i18n/referencedMessage';
import { parseOptionalMessageRef } from '../../shared/core/i18n/messageReference';
import { toRecord } from '../../shared/core/record';
import type { Translator } from '../../shared/properties/i18n/messageRef';
import { cleanErrorKeepingReference, stripAnsi } from './cleanError';
import { screenTranslate, translateErrorText, translateReference } from './i18n/translateErrorText';

/** `translate` defaults to the language on screen; a caller that already holds a translator may pass it. */
export function failureText(failure: unknown, translate: Translator = screenTranslate): string {
  const record = toRecord(failure);
  const reply = record?.['error'];
  if (typeof reply === 'string') {
    const reference = parseOptionalMessageRef(record?.['errorRef']);
    return reference === undefined ? translateErrorText(stripAnsi(reply), translate) : translateReference(stripAnsi(reply), reference, translate);
  }
  const text = cleanErrorKeepingReference(failure);
  const reference = parseOptionalMessageRef(record?.['messageRef']);
  return reference === undefined ? translateErrorText(text, translate) : translateReference(splitReferencedMessage(text).message, reference, translate);
}
