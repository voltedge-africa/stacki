// A document's styles as one text a picture of it can carry (documentPicture.ts).
//
// Each stylesheet is taken as it was written, not as the browser serialises its rules: Chromium writes a shorthand that
// holds a `var()` back as empty longhands, which would lose half of a design system's spacing. Only a stylesheet a
// script has added rules to is taken from its rules. Fonts and pictures are put in as data, and only those the
// document shows: a font family of sixty files is usually three in use.
import { eachOf, type PictureAssets } from './pictureAssets';

const FONT_FACE = /@font-face\s*\{[^}]*\}/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)/gi;

/** One stylesheet as the document applies it: where its addresses count from, and what the sheets above it put it in. */
interface AppliedSheet {
  readonly sheet: CSSStyleSheet;
  readonly base: string;
  /** `@media` and `@layer` around it, outermost first. */
  readonly around: readonly string[];
}

/** Every stylesheet of `document` in the order it counts: the ones a sheet imports come before the sheet. */
function appliedSheets(document: Document): readonly AppliedSheet[] {
  const applied: AppliedSheet[] = [];
  const own = [...document.styleSheets, ...document.adoptedStyleSheets].filter((sheet) => !sheet.disabled);
  // Taken from the end: a sheet is looked at twice, once to put its imports before it and once to keep it. Bounded by
  // the sheets the browser loaded, which ends a circle of imports itself.
  const waiting = own.map((sheet) => ({ sheet, base: document.baseURI, around: mediaOf(sheet.media), seen: false })).reverse();
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { sheet, base, around, seen } = next;
    if (seen) {
      applied.push({ sheet, base, around });
      continue;
    }
    waiting.push({ ...next, seen: true });
    const imports = (rulesOf(sheet) ?? []).filter(isImport).reverse();
    for (const rule of imports) {
      if (rule.styleSheet !== null) {
        const layer = rule.layerName;
        const inside = layer === null || layer === undefined ? [] : [`@layer ${layer}`];
        waiting.push({ sheet: rule.styleSheet, base: sheet.href ?? base, around: [...around, ...mediaOf(rule.media), ...inside], seen: false });
      }
    }
  }
  return applied;
}

function mediaOf(media: MediaList): readonly string[] {
  return media.mediaText === '' ? [] : [`@media ${media.mediaText}`];
}

export async function pictureStyles(document: Document, shownPictures: ReadonlySet<string>, assets: PictureAssets): Promise<string> {
  const sheets = appliedSheets(document);
  const texts: string[] = [];
  for (const sheet of sheets) {
    texts.push(await sheetText(sheet, assets));
  }
  const rules = texts.join('\n').replace(FONT_FACE, '');
  const pictures = new Map<string, string>();
  await eachOf([...shownPictures], async (address) => {
    const data = await assets.dataOf(address);
    if (data !== undefined) {
      pictures.set(address, data);
    }
  });
  // What is not shown is not loaded either, so its address is dropped: a picture may not name another file.
  const inlined = rules.replace(CSS_URL, (whole, double?: string, single?: string, bare?: string) => {
    const address = double ?? single ?? bare ?? '';
    return address.startsWith('data:') || address.startsWith('#') ? whole : `url("${pictures.get(address) ?? 'data:,'}")`;
  });
  return `${await fontFaces(document, sheets, assets)}\n${inlined}`;
}

/** One stylesheet's text, every address in it absolute, in what is around it. Its imports stand before it by themselves. */
async function sheetText({ sheet, base, around }: AppliedSheet, assets: PictureAssets): Promise<string> {
  const written = await writtenText(sheet, assets);
  if (written === undefined) {
    return '';
  }
  const own = absoluteAddresses(written, sheet.href ?? base)
    .replace(/@import[^;]*;/gi, '')
    .replace(/@charset[^;]*;/gi, '');
  return around.reduceRight((inside, outside) => `${outside} {\n${inside}\n}`, own);
}

async function writtenText(sheet: CSSStyleSheet, assets: PictureAssets): Promise<string | undefined> {
  const rules = rulesOf(sheet);
  const owner = sheet.ownerNode;
  const source = owner !== null && owner.nodeName.toLowerCase() === 'style' ? (owner.textContent ?? '') : undefined;
  const text = source ?? (sheet.href === null ? undefined : await assets.textOf(sheet.href));
  if (text !== undefined && text.trim() !== '' && (rules === undefined || rules.length === ruleCount(text))) {
    return text;
  }
  // Rules a script put in, or a sheet nobody could fetch: what the browser holds of it.
  return rules === undefined ? text : [...rules].map((rule) => (isImport(rule) ? '' : rule.cssText)).join('\n');
}

const counts = new Map<string, number>();

/** How many rules the browser reads out of `text`, or -1 where it cannot be asked. */
function ruleCount(text: string): number {
  const held = counts.get(text);
  if (held !== undefined) {
    return held;
  }
  let count = -1;
  try {
    const sheet = new CSSStyleSheet();
    // A constructed sheet ignores imports, which the real one counts.
    sheet.replaceSync(text);
    count = sheet.cssRules.length + (text.match(/@import[^;]*;/gi)?.length ?? 0);
  } catch {
    // An older engine: the written text is taken as it is.
  }
  counts.set(text, count);
  return count;
}

/** A sheet's rules; undefined for another origin's sheet, which does not show them. */
function rulesOf(sheet: CSSStyleSheet): readonly CSSRule[] | undefined {
  try {
    return [...sheet.cssRules];
  } catch {
    return undefined;
  }
}

function isImport(rule: CSSRule): rule is CSSImportRule {
  return 'styleSheet' in rule;
}

function absoluteAddresses(text: string, base: string): string {
  return text.replace(CSS_URL, (whole, double?: string, single?: string, bare?: string) => {
    const address = double ?? single ?? bare ?? '';
    return address === '' || address.startsWith('data:') || address.startsWith('#') ? whole : `url("${absolute(address, base)}")`;
  });
}

function absolute(address: string, base: string): string {
  try {
    return new URL(address, base).href;
  } catch {
    return address;
  }
}

/** The document's own `@font-face` rules for the faces it has loaded, each with its file. */
async function fontFaces(document: Document, sheets: readonly AppliedSheet[], assets: PictureAssets): Promise<string> {
  const loaded = new Set([...document.fonts].filter((face) => face.status === 'loaded').map(faceKey));
  const wanted: { readonly rule: CSSFontFaceRule; readonly address: string }[] = [];
  for (const { sheet, base } of sheets) {
    for (const rule of rulesOf(sheet) ?? []) {
      if (isFontFace(rule) && loaded.has(ruleKey(rule))) {
        const [, double, single, bare] = new RegExp(CSS_URL.source, 'i').exec(rule.style.getPropertyValue('src')) ?? [];
        const address = double ?? single ?? bare;
        if (address !== undefined) {
          wanted.push({ rule, address: absolute(address, sheet.href ?? base) });
        }
      }
    }
  }
  const faces: string[] = [];
  await eachOf(wanted, async ({ rule, address }) => {
    const data = await assets.dataOf(address);
    if (data !== undefined) {
      const kept = FACE_FIELDS.map((field) => [field, rule.style.getPropertyValue(field)] as const).filter(([, value]) => value !== '');
      faces.push(`@font-face { ${kept.map(([field, value]) => `${field}: ${value};`).join(' ')} src: url("${data}"); }`);
    }
  });
  return faces.join('\n');
}

const FACE_FIELDS = [
  'font-family',
  'font-style',
  'font-weight',
  'font-stretch',
  'unicode-range',
  'font-feature-settings',
  'font-variation-settings',
  'size-adjust',
];

function isFontFace(rule: CSSRule): rule is CSSFontFaceRule {
  return rule.cssText.startsWith('@font-face') && 'style' in rule;
}

// A face and its rule name the same family, weight, style and characters, each with its own quotes and defaults.
function faceKey(face: FontFace): string {
  return [face.family, face.weight, face.style, face.unicodeRange].map(plain).join('|');
}

function ruleKey(rule: CSSFontFaceRule): string {
  const field = (name: string, normal: string): string => rule.style.getPropertyValue(name) || normal;
  return [field('font-family', ''), field('font-weight', 'normal'), field('font-style', 'normal'), field('unicode-range', 'U+0-10FFFF')].map(plain).join('|');
}

const plain = (value: string): string => value.replace(/["']/g, '').replace(/\s+/g, ' ').trim().toLowerCase().replace('bold', '700').replace('normal', '400');
