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

/** The component preview route's document (electron/previewServer/componentPreview.ts), under any base the site has. */
export function isComponentPreview(address: string): boolean {
  return /\/__avb\/preview\/?(\?|$)/.test(address);
}

/** The dev server's module for one stylesheet of an Astro file, asked for only to reload that style while it is edited. */
const STYLE_MODULE = /<script type="module" src="[^"<>]*\?astro&(?:amp;)?type=style[^"<>]*"><\/script>\s*/g;

/**
 * A preview document without its style modules: its `<style>` elements already carry the CSS. Each module is a request
 * and an element the engine never gives the memory of back, a hundred or more per preview on a large site, and a person
 * browses hundreds of previews; what is lost is a style changing inside a preview that is already open.
 */
export function withoutStyleModules(document: string): string {
  return document.replace(STYLE_MODULE, '');
}

/** The frame script as the proxy serves it: its address on the proxy, its bytes, and how a document and a policy name it. */
export interface ServedScript {
  /** The path it is served under, its content's hash in the name: another build is another address. */
  readonly path: string;
  readonly body: Buffer;
  /** The CSP source expression that allows exactly it, where the element carries the same hash (CSP 3, "external hash"). */
  readonly hash: string;
  /** The element that loads it, before anything after it runs. `nonce` is the site's own, where its policy goes by one. */
  readonly element: (nonce: string | undefined) => string;
}

export function servedScript(source: string): ServedScript {
  const body = Buffer.from(source, 'utf8');
  const digest = createHash('sha256').update(body);
  const base64 = digest.copy().digest('base64');
  const path = `/.webstudio/frame-${digest.digest('hex').slice(0, 32)}.js`;
  return {
    path,
    body,
    hash: `'sha256-${base64}'`,
    // A classic script without `async` or `defer`: the parser waits for it, so it runs before any of the site's.
    element: (nonce) => `<script src="${path}" integrity="sha256-${base64}"${nonce === undefined ? '' : ` nonce="${nonce}"`}></script>`,
  };
}

/** The nonce a site's policies let scripts in by, when they do: one of the characters base64 and base64url have. */
export function policyNonce(policies: readonly string[]): string | undefined {
  for (const policy of policies) {
    const scripts = /(?:^|;)\s*(?:script-src(?:-elem)?|default-src)\s[^;]*'nonce-([A-Za-z0-9+/_=-]+)'/i.exec(policy);
    if (scripts?.[1] !== undefined) {
      return scripts[1];
    }
  }
  return undefined;
}

const SCRIPT_DIRECTIVES = ['script-src', 'script-src-elem'] as const;

/** How a policy names the frame script: by its address, and by its hash for a policy that lists no addresses it obeys. */
interface AllowedScript {
  readonly address: string;
  readonly hash: string;
}

/**
 * A site's Content-Security-Policy as the canvas needs it: without `frame-ancestors` (the editor's page frames the
 * site, which is the point of a preview), and with the frame script allowed wherever the policy would refuse it. Its
 * address is enough for most policies; its hash as well covers `'strict-dynamic'`, under which addresses are ignored.
 * A policy that allows every inline script gets the address alone: a hash beside 'unsafe-inline' would turn that
 * permission off for the site's own scripts.
 */
export function framablePolicy(policy: string, script: AllowedScript): string {
  const directives = policy
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive.length > 0)
    .map((directive) => directive.split(/\s+/))
    .filter((words) => words[0]?.toLowerCase() !== 'frame-ancestors');
  const named = (name: string): string[] | undefined => directives.find((words) => words[0]?.toLowerCase() === name);
  const scripts = SCRIPT_DIRECTIVES.map(named).filter((words) => words !== undefined);
  for (const words of scripts) {
    allowScript(words, script);
  }
  const fallback = named('default-src');
  if (scripts.length === 0 && fallback !== undefined) {
    // No script directive: scripts fall back to default-src. A script directive of its own, with the fallback's
    // sources and ours, changes nothing else.
    const added = ['script-src', ...fallback.slice(1)];
    allowScript(added, script);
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

function allowScript(words: string[], script: AllowedScript): void {
  const inline = allowsEveryInline(words);
  const none = words.findIndex((source, index) => index > 0 && source.toLowerCase() === "'none'");
  if (none > 0) {
    words.splice(none, 1);
  }
  words.push(script.address);
  if (!inline) {
    words.push(script.hash);
  }
}
