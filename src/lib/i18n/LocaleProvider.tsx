// Provides `t` to the tree without blocking the first render: English is on screen at once, and
// when the person's language is another one its catalog is imported in the background and the
// text swaps when it arrives. A failed import leaves English and says why in the console.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { assert } from '../../../shared/core/assert';
import { localeDirection, type Locale, type LocalePreference } from '../../../shared/core/i18n/locales';
import { resolveLocale } from '../../../shared/core/i18n/parseLocale';
import { buildLocaleValue, ENGLISH, LocaleContext, warnOnce, type LocaleValue } from './localeContext';
import type { CatalogSource } from './loadCatalog';
import { setScreenTranslator } from './translateErrorText';
import { readLocalePreference, subscribeLocalePreference, systemLanguageTags } from './localeStore';

interface Props {
  readonly children: ReactNode;
  /** Where the languages come from: Desktop's in parts (desktopCatalogs.ts), Studio's whole (loadCatalog.ts). */
  readonly catalogs: CatalogSource;
  /** Replaced by tests; the app asks the system. */
  readonly languageTags?: readonly string[];
  /** Desktop passes the bridge that tells the main process (menu, dialogs); called on mount and at every change of the stored choice. */
  readonly onPreference?: (preference: LocalePreference) => void;
}

export function LocaleProvider({ children, catalogs, languageTags, onPreference }: Props) {
  const preference = useSyncExternalStore(subscribeLocalePreference, readLocalePreference, readLocalePreference);
  const wanted: Locale = resolveLocale(preference, languageTags ?? systemLanguageTags());
  const [value, setValue] = useState<LocaleValue>(ENGLISH);
  useEffect(() => {
    onPreference?.(preference);
  }, [preference, onPreference]);
  useEffect(() => {
    let current = true;
    const show = (next: LocaleValue): void => {
      if (current) {
        setValue(next);
      }
    };
    const stop = (): void => {
      current = false;
    };
    if (wanted === 'en') {
      const ready = catalogs.englishReady();
      if (ready === undefined) {
        setValue(ENGLISH);
      } else {
        void ready.then(() => show(ENGLISH));
      }
      return stop;
    }
    void catalogs.load(wanted).then((result) => {
      if (result.ok) {
        show(buildLocaleValue(wanted, result.value, warnOnce()));
      } else {
        console.warn(`[i18n] ${result.error.message}`);
      }
    });
    return stop;
  }, [wanted, catalogs]);
  // The same language with a text it lacked a moment ago: a new value, so everything that reads it is drawn again.
  useEffect(() => catalogs.subscribe(() => setValue((held) => ({ ...held }))), [catalogs]);
  // Before any effect of the tree that might report a failure, so it is worded in the language being drawn.
  useLayoutEffect(() => setScreenTranslator(value.translate), [value.translate]);
  // The document's language and direction follow what is on screen, not what was asked for, so
  // assistive technology never reads English text as Spanish while the catalog is on its way.
  useEffect(() => {
    assert(value.locale.length > 0, 'LocaleProvider: the active locale is set');
    document.documentElement.lang = value.locale;
    document.documentElement.dir = localeDirection(value.locale);
  }, [value.locale]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}
