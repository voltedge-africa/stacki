// What the preview proxy changes in what passes through it (previewProxy.ts), as pure functions: an address, a
// document's first bytes, a Content-Security-Policy. No I/O here, so each rule is tested on its own.
import { createHash } from 'node:crypto';

/** An `http://host:port` at the start of a text, up to the path, query or fragment. A host is at most 253 characters. */
const HTTP_ORIGIN = /^http:\/\/[^/?#\s]{1,260}/;
const ORIGIN_CHARS_MAX = 'http://'.length + 260;

/**
 * `text` with its origin swapped when it is an address under one of `origins`' keys: `http://127.0.0.1:4321` and
 * `http://127.0.0.1:4321/about/?draft#top` both are; a sentence that mentions the address is not. Everything after
 * the origin is kept as it is.
 */
export function swapOrigin(text: string, origins: ReadonlyMap<string, string>): string {
  if (origins.size === 0 || !text.startsWith('http://')) {
    return text;
  }
  // Only the head is searched: a text value may be a whole page, and an origin is short.
  const match = HTTP_ORIGIN.exec(text.length > ORIGIN_CHARS_MAX ? text.slice(0, ORIGIN_CHARS_MAX) : text);
  const origin = match?.[0];
  if (origin === undefined) {
    return text;
  }
  const replacement = origins.get(origin);
  return replacement === undefined ? text : replacement + text.slice(origin.length);
}

const BYTE_ORDER_MARK = '\u00ef\u00bb\u00bf';
const DOCTYPE = '<!doctype';

/**
 * Where the frame script goes in a document that starts with `head` (its bytes read one character each): after the
 * doctype, so the document stays in standards mode, and before everything else, so the script runs before any of
 * the site's. Comments and space before the doctype are passed over. Undefined when `head` ends before that can be
 * said and more of the document is still to come.
 */
export function injectionOffset(head: string, more: 'more-to-come' | 'complete'): number | undefined {
  // What an unfinished token answers: wait for the rest of it, or, when no more is coming, go before it.
  const unfinished = (at: number): number | undefined => (more === 'more-to-come' ? undefined : at);
  let at = head.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : 0;
  // Each pass moves `at` forward past space or one comment, or returns: the head's length is the bound.
  for (let passes = 0; passes <= head.length; passes += 1) {
    const rest = head.slice(at);
    const space = rest.length - rest.trimStart().length;
    if (space > 0) {
      at += space;
      continue;
    }
    if (rest.length === 0) {
      return unfinished(at);
    }
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->', 4);
      if (end < 0) {
        return unfinished(at);
      }
      at += end + 3;
      continue;
    }
    const start = rest.slice(0, DOCTYPE.length).toLowerCase();
    if (start === DOCTYPE) {
      const end = rest.indexOf('>');
      return end < 0 ? unfinished(at) : at + end + 1;
    }
    // `<!doc` at the very end of what has arrived may yet be a doctype, or a comment.
    if (rest.length < DOCTYPE.length && (DOCTYPE.startsWith(start) || '<!--'.startsWith(start))) {
      return unfinished(at);
    }
    return at;
  }
  return at;
}

/** The inline script element for `source`, and the CSP source expression that allows exactly it. */
export function inlineScript(source: string): { readonly element: string; readonly hash: string } {
  return { element: `<script>${source}</script>`, hash: `'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'` };
}

const SCRIPT_DIRECTIVES = ['script-src', 'script-src-elem'] as const;

/**
 * A site's Content-Security-Policy as the canvas needs it: without `frame-ancestors` (the editor's page frames the
 * site, which is the point of a preview), and with the frame script allowed by its hash wherever the policy would
 * refuse an inline script. A policy that already allows every inline script is left to: adding a hash to it would
 * turn that permission off for the site's own scripts (CSP ignores 'unsafe-inline' beside a hash).
 */
export function framablePolicy(policy: string, scriptHash: string): string {
  const directives = policy
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive.length > 0)
    .map((directive) => directive.split(/\s+/))
    .filter((words) => words[0]?.toLowerCase() !== 'frame-ancestors');
  const named = (name: string): string[] | undefined => directives.find((words) => words[0]?.toLowerCase() === name);
  const scripts = SCRIPT_DIRECTIVES.map(named).filter((words) => words !== undefined);
  for (const words of scripts) {
    allowScript(words, scriptHash);
  }
  const fallback = named('default-src');
  if (scripts.length === 0 && fallback !== undefined && !allowsEveryInline(fallback)) {
    // No script directive: scripts fall back to default-src, which says nothing of a hash. A script directive of
    // its own, with the fallback's sources and the hash, changes nothing else.
    const added = ['script-src', ...fallback.slice(1)];
    allowScript(added, scriptHash);
    directives.push(added);
  }
  return directives.map((words) => words.join(' ')).join('; ');
}

function allowsEveryInline(words: readonly string[]): boolean {
  const sources = words.slice(1).map((source) => source.toLowerCase());
  const pinned = sources.some(
    (source) => source.startsWith("'nonce-") || source.startsWith("'sha256-") || source.startsWith("'sha384-") || source.startsWith("'sha512-"),
  );
  return sources.includes("'unsafe-inline'") && !pinned;
}

function allowScript(words: string[], scriptHash: string): void {
  if (allowsEveryInline(words)) {
    return;
  }
  const none = words.findIndex((source, index) => index > 0 && source.toLowerCase() === "'none'");
  if (none > 0) {
    words.splice(none, 1);
  }
  words.push(scriptHash);
}
