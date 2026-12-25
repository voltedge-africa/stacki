// Takes the comments and the indentation out of a staged module.
//
// Why: a runtime keeps the whole source of every module it has loaded, comments included, and keeps a file with one
// character outside Latin-1 at two bytes for every character: a dash in a comment doubles its module in memory. With
// the reference project open the server's loaded sources took 14 MB, about half of it comments (most of it Effect's
// documentation) and the doubling (docs/plans/thin-client.md).
//
// The words of the program are kept exactly, and every line stays on its line, so a stack trace of the staged server
// names the lines of the build. A licence comment (`/*!`, `@license`, `@preserve`) stays, and so does `@vite-ignore`.

import ts from 'typescript';

/** A character a one-byte string cannot hold. */
const WIDE = /[^\u0000-\u00ff]/g;
const WIDE_AFTER_BACKSLASHES = /(\\*)([^\u0000-\u00ff])/g;
/** A licence, or a hint a tool reads where the code is: the site's dev server loads some of these modules. */
const KEPT_COMMENT = /^\/\*!|@license|@preserve|@vite-ignore/;
const COMMENT_OR_LINE_END = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|\n/g;
/** What `\uXXXX` adds to a source for one character. */
const ESCAPE_CHARACTERS_ADDED = 5;

interface Piece {
  readonly text: string;
  readonly isString: boolean;
}

/** The module's text without what no program reads; the text given when it does not parse as JavaScript. */
export function stripSource(source: string, fileName: string): string {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (parseFailed(file)) {
    return source;
  }
  const shebang = /^#![^\n]*/.exec(source)?.[0] ?? '';
  const pieces: Piece[] = [{ text: shebang, isString: false }];
  let writtenTo = shebang.length;
  for (const token of tokensOf(file)) {
    const start = token.kind === ts.SyntaxKind.EndOfFileToken ? source.length : token.getStart(file);
    pieces.push({ text: gapOf(source.slice(writtenTo, start)), isString: false });
    writtenTo = Math.max(writtenTo, token.getEnd());
    pieces.push({ text: source.slice(start, token.getEnd()), isString: token.kind === ts.SyntaxKind.StringLiteral });
  }
  return narrowed(pieces);
}

/** What stands between two words: the comments kept and the lines it ended, or else one space. */
function gapOf(gap: string): string {
  if (gap === '') {
    return '';
  }
  // Between two words there are only spaces, line ends and comments, so this reads no string as a comment.
  const kept = (gap.match(COMMENT_OR_LINE_END) ?? []).map((part) => (KEPT_COMMENT.test(part) ? part : part.replace(/[^\n]/g, ''))).join('');
  return kept === '' ? ' ' : kept;
}

/**
 * The pieces as one text, its strings' wide characters escaped when that leaves the whole file narrow and smaller in
 * memory than two bytes a character. A file of translations stays as it is.
 */
function narrowed(pieces: readonly Piece[]): string {
  const text = pieces.map((piece) => piece.text).join('');
  let wideInStringsCount = 0;
  let wideElsewhereCount = 0;
  for (const piece of pieces) {
    const count = piece.text.match(WIDE)?.length ?? 0;
    if (piece.isString) {
      wideInStringsCount += count;
    } else {
      wideElsewhereCount += count;
    }
  }
  if (wideInStringsCount === 0 || wideElsewhereCount > 0 || wideInStringsCount * ESCAPE_CHARACTERS_ADDED >= text.length) {
    return text;
  }
  return pieces.map((piece) => (piece.isString ? escaped(piece.text) : piece.text)).join('');
}

function escaped(literal: string): string {
  return literal.replace(WIDE_AFTER_BACKSLASHES, (_match, slashes: string, character: string) => {
    // An odd backslash escapes the character itself, which the escape written here already says.
    const kept = slashes.length % 2 === 0 ? slashes : slashes.slice(1);
    return `${kept}\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

/** Every word of the file in order, documentation comments left out. Not recursive: a long chain of `+` is deep. */
function* tokensOf(file: ts.SourceFile): Generator<ts.Node> {
  const pending: ts.Node[] = [file];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const children = node.getChildren(file).filter((child) => child.kind < ts.SyntaxKind.FirstJSDocNode || child.kind > ts.SyntaxKind.LastJSDocNode);
    if (children.length === 0) {
      if (node !== file) {
        yield node;
      }
      continue;
    }
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        pending.push(child);
      }
    }
  }
}

function parseFailed(file: ts.SourceFile): boolean {
  const diagnostics: unknown = Reflect.get(file, 'parseDiagnostics');
  return Array.isArray(diagnostics) && diagnostics.length > 0;
}
