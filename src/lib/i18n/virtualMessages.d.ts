// The module scripts/build/messageCatalogs.mts writes for the Desktop build: the start screen's English, and an importer
// for each part of each language.
declare module 'virtual:webstudio-messages' {
  export const startEnglish: import('../../../shared/core/i18n/catalog').Catalog;
  export const importers: import('./catalogParts').CatalogPartImporters;
}
