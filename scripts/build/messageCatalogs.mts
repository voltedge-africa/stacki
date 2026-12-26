// The Desktop renderer's message catalogs, divided at build time (docs/i18n.md, "Loading").
//
// A catalog directory holds one file per namespace. The renderer loads them in two parts, `start` and `rest`
// (src/lib/i18n/catalogParts.ts), each part of each language a chunk of its own. The index files that merge a language
// are for whoever wants it whole (the main process, Studio, the suites, and `MessageKey`); 36 more by hand, two for each
// language, would only be lists to forget. So the bundler gets them written from the directory:
//
//   virtual:webstudio-messages                    English's start part, and the importers of every part
//   virtual:webstudio-messages/<directory>/<part> one part, merged
//
// and `messages/en/index`, which much of the shared code reads English from, resolves to the store that knows which
// parts are loaded (src/lib/i18n/desktopCatalogs.ts). Types still come from the real file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite-plus';
import { assert } from '../policy/assert.mts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MESSAGES = path.join(ROOT, 'shared/properties/i18n/messages');
const ENGLISH_INDEX = path.join(MESSAGES, 'en/index.ts');
const ENGLISH_IN_PARTS = path.join(ROOT, 'src/lib/i18n/desktopCatalogs.ts');
const VIRTUAL = 'virtual:webstudio-messages';

/**
 * The namespaces the start screen's own code uses, its dialogs included, and `error`, which main words its failures from.
 * scripts/reports/clientWeight.mts names a missing one. A key of any other namespace drawn there shows an ellipsis until
 * the rest has loaded.
 */
export const START_NAMESPACES: readonly string[] = ['deepLink', 'dialog', 'error', 'formatting', 'publish', 'rail', 'recovery', 'ui', 'welcome', 'workspace'];

/** Every namespace, by the files English has; the parity suite holds the other languages to the same ones. */
export function messageNamespaces(): readonly string[] {
  return fs
    .readdirSync(path.join(MESSAGES, 'en'))
    .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
    .map((name) => name.slice(0, -'.ts'.length))
    .sort();
}

/** Each locale and its catalog directory, from the one table of them (shared/core/i18n/locales.ts). */
function localeDirectories(): readonly { readonly locale: string; readonly directory: string }[] {
  const table = fs.readFileSync(path.join(ROOT, 'shared/core/i18n/locales.ts'), 'utf8');
  const rows = [...table.matchAll(/^ {2}'?([A-Za-z-]+)'?: \{ nativeName: '[^']*', directory: '([A-Za-z]+)'/gm)];
  const locales = rows.map(([, locale = '', directory = '']) => ({ locale, directory }));
  const shipped = fs.readdirSync(MESSAGES, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert(locales.length === shipped.length, 'messageCatalogs: every catalog directory has its row in LOCALE_INFO');
  return locales;
}

function partSource(directory: string, part: string): string {
  const namespaces = messageNamespaces().filter((namespace) => START_NAMESPACES.includes(namespace) === (part === 'start'));
  assert(namespaces.length > 0, `messageCatalogs: the part ${part} has namespaces`);
  return [
    ...namespaces.map((namespace) => `import { messages as ${namespace} } from ${JSON.stringify(path.join(MESSAGES, directory, `${namespace}.ts`))};`),
    `export const messages = { ${namespaces.map((namespace) => `...${namespace}`).join(', ')} };`,
  ].join('\n');
}

function indexSource(): string {
  // English's start part is the first chunk's own, so its importer hands over what is already there.
  const rows = localeDirectories().map(({ locale, directory }) => {
    const start = directory === 'en' ? 'Promise.resolve({ messages: startEnglish })' : `import(${JSON.stringify(`${VIRTUAL}/${directory}/start`)})`;
    return `  ${JSON.stringify(locale)}: { start: () => ${start}, rest: () => import(${JSON.stringify(`${VIRTUAL}/${directory}/rest`)}) },`;
  });
  return [
    `import { messages as startEnglish } from ${JSON.stringify(`${VIRTUAL}/en/start`)};`,
    'export { startEnglish };',
    'export const importers = {',
    ...rows,
    '};',
  ].join('\n');
}

export const messageCatalogs: Plugin = {
  name: 'webstudio-message-catalogs',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === VIRTUAL || source.startsWith(`${VIRTUAL}/`)) {
      return `\0${source}`;
    }
    if (
      importer !== undefined &&
      /\/en\/index(?:\.ts)?$/.test(source) &&
      path.resolve(path.dirname(importer), source).replace(/(?:\.ts)?$/, '.ts') === ENGLISH_INDEX
    ) {
      return ENGLISH_IN_PARTS;
    }
    return undefined;
  },
  load(id) {
    if (id === `\0${VIRTUAL}`) {
      return indexSource();
    }
    if (id.startsWith(`\0${VIRTUAL}/`)) {
      const [directory = '', part = ''] = id.slice(VIRTUAL.length + 2).split('/');
      return partSource(directory, part);
    }
    return undefined;
  },
};
