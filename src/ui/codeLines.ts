// Code as lines of tokens: the shapes every colored text is made of, which language a file or a fence is in, and the plain
// lines that show until, or instead of, coloring. No grammar is imported here: they load when code is first colored
// (CodeBlock.tsx, codeHighlight.ts), so a dialog that shows one command does not bring five parsers with it.

/** How one token looks: the properties a rule sets, as React and the DOM name them. */
export type CodeTokenStyle = {
  readonly color?: string;
  readonly fontStyle?: string;
  readonly fontWeight?: string;
  readonly textDecoration?: string;
};

/** A run of text with its color. A token with no style is plain text. */
export interface CodeToken {
  readonly text: string;
  readonly style?: CodeTokenStyle | undefined;
}

/** A line of tokens. Joining a line's texts gives the source line, without its break. */
export type CodeLine = readonly CodeToken[];

export type CodeLanguage = 'astro' | 'commit' | 'css' | 'html' | 'javascript' | 'json' | 'markdown' | 'robots' | 'shell' | 'toml' | 'typescript' | 'yaml';

// A file extension or a Markdown fence name, and the language it means. Formats
// with no grammar here stay out: they show as plain text in the same type rather
// than colored by a parser that misreads them. TOML and YAML have small lexers of
// their own (tomlSyntax.ts, yamlSyntax.ts).
const CODE_LANGUAGE_NAMES: Readonly<Record<string, CodeLanguage>> = {
  astro: 'astro',
  bash: 'shell',
  cjs: 'javascript',
  console: 'shell',
  css: 'css',
  htm: 'html',
  html: 'html',
  javascript: 'javascript',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'javascript',
  less: 'css',
  markdown: 'markdown',
  md: 'markdown',
  mdx: 'markdown',
  mjs: 'javascript',
  mts: 'typescript',
  sass: 'css',
  scss: 'css',
  sh: 'shell',
  shell: 'shell',
  svg: 'html',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  vue: 'html',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'shell',
};

/** The language a Markdown fence names, when it names one this app can color. */
export function languageNamed(name: string): CodeLanguage | undefined {
  return Object.hasOwn(CODE_LANGUAGE_NAMES, name.toLowerCase()) ? CODE_LANGUAGE_NAMES[name.toLowerCase()] : undefined;
}

/** The language of a path, by extension. */
export function languageFor(filePath: string | undefined): CodeLanguage | undefined {
  const extension = /\.([a-z0-9]+)$/.exec((filePath ?? '').toLowerCase())?.[1];
  return extension === undefined ? undefined : languageNamed(extension);
}

/** Text as lines of plain tokens: what shows until, or instead of, coloring. */
export function plainCodeLines(text: string): readonly CodeLine[] {
  return text.split('\n').map((line) => (line === '' ? [] : [{ text: line }]));
}
