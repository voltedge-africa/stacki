// The catalogs in two parts, for a window that starts on a screen with little to say: `start` holds the namespaces the
// start screen's own code words itself with, `rest` everything else (scripts/build/messageCatalogs.mts divides them).
// English's start part is in the first chunk, so the first render never waits. `rest` is loaded with the first code that
// needs it, and only in the language on screen: English text is not loaded beside another language unless it is needed.
//
// It is needed when a translation is missing or broken. English's catalog, as the rest of the code reads it, is the view
// made here (`english`): a message whose part is not loaded is answered with the language on screen, and when that has
// none either, the English part is asked for, an ellipsis stands in for the text, and everything is drawn again when it
// arrives. A key no part has is no English message, as ever, and asserts in the translator.
import { err, ok, type AppError, type Result } from '../../../shared/core/result';
import type { Catalog, MessageValue } from '../../../shared/core/i18n/catalog';
import { LOCALE_DEFAULT, type Locale } from '../../../shared/core/i18n/locales';
import { importCatalog, type CatalogSource } from './loadCatalog';

export const CATALOG_PARTS = ['start', 'rest'] as const;
export type CatalogPart = (typeof CATALOG_PARTS)[number];
type PartImporters<Part> = Readonly<Record<CatalogPart, () => Promise<Part>>>;
/** English is typed text of this build, used as it is; a translation is checked when it arrives, as it always was. */
export type CatalogPartImporters = Readonly<Record<Exclude<Locale, 'en'>, PartImporters<unknown>>> & {
  readonly en: PartImporters<{ readonly messages: Catalog }>;
};

/** What stands in for a text on its way: neither a raw key nor a blank. */
const TEXT_ON_ITS_WAY = '…';

export interface CatalogStore extends CatalogSource {
  /** English as `messages/en/index.ts` offers it: every key it has, or can say in another way for now. */
  readonly english: Catalog;
  /** Loads everything the interface can say in `locale`, before code that says it runs. In English when `locale` cannot be loaded; rejects when that fails too. */
  readonly loadRest: (locale: Locale) => Promise<void>;
}

/** One store per window. Mutable state, owned here: the parts loaded so far, bounded by the locales times the parts. */
export function createCatalogStore(startEnglish: Catalog, importers: CatalogPartImporters): CatalogStore {
  const held = new Map<Locale, Record<string, MessageValue>>([[LOCALE_DEFAULT, { ...startEnglish }]]);
  const loaded = new Map<string, Promise<Result<undefined, AppError>>>([[`${LOCALE_DEFAULT}:start`, Promise.resolve(ok(undefined))]]);
  const settled = new Set<string>([`${LOCALE_DEFAULT}:start`]);
  const listeners = new Set<() => void>();
  let isRestWanted = false;
  let shown: Locale = LOCALE_DEFAULT;

  const catalogOf = (locale: Locale): Record<string, MessageValue> => {
    const catalog = held.get(locale) ?? {};
    held.set(locale, catalog);
    return catalog;
  };

  // Each part of each language is imported once, concurrent callers sharing the import; a failure is not remembered.
  const loadPart = (locale: Locale, part: CatalogPart): Promise<Result<undefined, AppError>> => {
    const id = `${locale}:${part}`;
    const running = loaded.get(id);
    if (running !== undefined) {
      return running;
    }
    const imported = locale === 'en' ? importEnglish(importers.en[part]) : importCatalog(locale, importers[locale][part]);
    const started = imported.then((result) => {
      if (!result.ok) {
        loaded.delete(id);
        return result;
      }
      Object.assign(catalogOf(locale), result.value);
      settled.add(id);
      return ok(undefined);
    });
    loaded.set(id, started);
    return started;
  };

  // Every part wanted so far. `rest` may become wanted while `start` is on its way, so it is asked about afterwards.
  const load = async (locale: Locale): Promise<Result<Catalog, AppError>> => {
    const start = await loadPart(locale, 'start');
    const rest = start.ok && isRestWanted ? await loadPart(locale, 'rest') : start;
    if (!rest.ok) {
      return rest;
    }
    shown = locale;
    return ok(catalogOf(locale));
  };

  const loadRest = async (locale: Locale): Promise<void> => {
    isRestWanted = true;
    const result = await load(locale);
    if (result.ok) {
      return;
    }
    console.warn(`[i18n] ${result.error.message}`);
    const english = await load(LOCALE_DEFAULT);
    if (!english.ok) {
      throw new Error(english.error.message);
    }
  };

  const messageOf = (key: string): MessageValue | undefined => catalogOf(LOCALE_DEFAULT)[key] ?? catalogOf(shown)[key];

  // The English part a missing text is in; whoever drew without it draws again.
  const fetchEnglish = (): void => {
    if (!loaded.has(`${LOCALE_DEFAULT}:rest`)) {
      void loadPart(LOCALE_DEFAULT, 'rest').then((result) => {
        if (!result.ok) {
          console.warn(`[i18n] ${result.error.message}`);
          return;
        }
        for (const listener of listeners) {
          listener();
        }
      });
    }
  };

  const english = new Proxy(catalogOf(LOCALE_DEFAULT), {
    get: (_target, key) => {
      if (typeof key !== 'string') {
        return undefined;
      }
      const message = messageOf(key);
      if (message !== undefined || settled.has(`${LOCALE_DEFAULT}:rest`)) {
        return message;
      }
      fetchEnglish();
      return TEXT_ON_ITS_WAY;
    },
    // `Object.hasOwn`: the guard that lets a key from outside the code reach `translate`. Yes only for a text that is here.
    getOwnPropertyDescriptor: (_target, key) => {
      const value = typeof key === 'string' ? messageOf(key) : undefined;
      return value === undefined ? undefined : { value, configurable: true, enumerable: true, writable: false };
    },
  });

  return {
    english,
    load,
    loadRest,
    englishReady: () => {
      if (!isRestWanted || settled.has(`${LOCALE_DEFAULT}:rest`)) {
        shown = LOCALE_DEFAULT;
        return undefined;
      }
      return load(LOCALE_DEFAULT).then(() => undefined);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

async function importEnglish(importer: () => Promise<{ readonly messages: Catalog }>): Promise<Result<Catalog, AppError>> {
  try {
    return ok((await importer()).messages);
  } catch (failure: unknown) {
    // i18n-ignore: a developer diagnostic about a catalog that could not load, so it cannot itself be translated.
    return err({ code: 'catalog-import-failed', message: `Could not load the en catalog: ${String(failure)}` });
  }
}
