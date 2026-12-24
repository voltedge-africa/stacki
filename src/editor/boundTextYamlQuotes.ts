// What the tracing of a page's texts (boundText.ts) says about YAML without reading any: a scalar's spelling and a place's
// line. Apart from boundTextYaml.ts, which brings the YAML parser and loads with the first YAML file a page's text comes from.
import { assert } from '../../shared/core/assert';

/** How a YAML scalar is spelled, so a rewrite keeps the file's own style. */
export const YAML_QUOTES = ['yaml-plain', 'yaml-single', 'yaml-double'] as const;
export type YamlQuote = (typeof YAML_QUOTES)[number];

export const isYamlQuote = (quote: string): quote is YamlQuote => YAML_QUOTES.some((entry) => entry === quote);

/** The 1-based line `offset` falls on in `text`. */
export function lineAt(text: string, offset: number): number {
  assert(offset >= 0, 'A line is asked for an offset inside the text');
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let index = 0; index < end; index++) {
    if (text.charCodeAt(index) === 10) {
      line++;
    }
  }
  return line;
}
