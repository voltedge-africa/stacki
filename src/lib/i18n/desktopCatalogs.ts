// The Desktop window's languages, in parts (catalogParts.ts). Its build also reads this file's English wherever the
// code says `messages/en/index` (scripts/build/messageCatalogs.mts), so nothing in the window holds the whole English
// catalog but the parts loaded here.
import { importers, startEnglish } from 'virtual:webstudio-messages';
import { resolveLocale } from '../../../shared/core/i18n/parseLocale';
import { createCatalogStore, type CatalogStore } from './catalogParts';
import { readLocalePreference, systemLanguageTags } from './localeStore';

export const DESKTOP_CATALOGS: CatalogStore = createCatalogStore(startEnglish, importers);

/** English, as `messages/en/index.ts` offers it. Named `messages` because it stands in for that module's export. */
export const messages = DESKTOP_CATALOGS.english;

/**
 * Imports code that says more than the start screen does (a project's, Settings'), once the window has the words for it
 * in the person's language. In that order, because such code may word a constant as it is evaluated.
 */
export async function importWithMessages<Module>(load: () => Promise<Module>): Promise<Module> {
  await DESKTOP_CATALOGS.loadRest(resolveLocale(readLocalePreference(), systemLanguageTags()));
  return load();
}
