// The web addresses a piece of text names, parsed, for assertions about hosts.
//
// Goal: suites check that a message names a host, that generated code links to
// a site, or that nothing asked another origin. A substring test on the text
// (`text.includes('example.com')`) also passes for `example.com.evil.test` or
// `notexample.com`, so it states less than the test means. Parsing each
// address with URL and comparing its parts exactly states what is meant.
//
// Method: find every token shaped like an address, with or without a scheme
// (`https://a.test/x`, `git.example.com`), drop the sentence punctuation that
// can follow it, and parse it with URL; tokens URL refuses are skipped. The
// text is bounded so a runaway input fails loudly instead of scanning forever.
const TEXT_LENGTH_MAX = 1_000_000;
// An optional scheme, a dotted host name, an optional port, then a path,
// query or fragment up to whitespace, a quote or a bracket.
const ADDRESS_TOKEN = /(?:[a-z][a-z0-9+.-]*:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#][^\s"'`<>()[\]{}]*)?/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Every address in `text` that URL accepts, in order. */
export function urlsIn(text: string): URL[] {
  // A JavaScript caller can still pass anything; the check stays for it.
  const given: unknown = text;
  if (typeof given !== 'string') {
    throw new Error(`urlsIn: expected a string, got ${typeof given}`);
  }
  if (text.length > TEXT_LENGTH_MAX) {
    throw new Error(`urlsIn: text of ${text.length} characters exceeds ${TEXT_LENGTH_MAX}`);
  }
  const urls: URL[] = [];
  for (const match of text.matchAll(ADDRESS_TOKEN)) {
    const token = match[0].replace(TRAILING_PUNCTUATION, '');
    const absolute = SCHEME.test(token) ? token : `http://${token}`;
    if (URL.canParse(absolute)) {
      urls.push(new URL(absolute));
    }
  }
  return urls;
}

/** The host name of every address in `text`, in order. */
export function hostsIn(text: string): string[] {
  return urlsIn(text).map((url) => url.hostname);
}
