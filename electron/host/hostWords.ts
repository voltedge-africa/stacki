// The words of the failures the host layer reports to a person. The host may not reach the server's translator
// (lib/mainLocale.ts), which is above it, so the services hand theirs down once (core/appServices.ts). Until they do,
// as in a suite of one host module, the words are English.
import { createTranslator, type MessageParams } from '../../shared/core/i18n/catalog';
import { messages as errorEnglish } from '../../shared/properties/i18n/messages/en/error';

type HostMessageKey = Extract<keyof typeof errorEnglish, `error.server.${string}`>;
type Translate = (key: HostMessageKey, params?: MessageParams) => string;

let translate: Translate = createTranslator({
  locale: 'en',
  catalog: errorEnglish,
  fallback: errorEnglish,
  onIssue: (issue) => console.warn(`[i18n] ${issue.kind} ${issue.key}`),
});

/** Makes the host speak through `spoken`, which follows the person's language. */
export function setHostTranslator(spoken: Translate): void {
  translate = spoken;
}

export function hostWords(key: HostMessageKey, params?: MessageParams): string {
  return translate(key, params);
}
