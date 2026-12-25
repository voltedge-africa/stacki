// Where the caret would go at a point of the viewport, in any browser. Chromium and WebKit had `caretRangeFromPoint`
// first; the standard's `caretPositionFromPoint` is what older Firefoxes have alone. A document with neither (jsdom)
// answers nothing, as one does for a point that is on no text.
/// <reference lib="dom" />

/** A collapsed range at the point, or undefined when no caret goes there. */
export function caretRangeAt(owner: Document, x: number, y: number): Range | undefined {
  if (typeof owner.caretRangeFromPoint === 'function') {
    return owner.caretRangeFromPoint(x, y) ?? undefined;
  }
  const position = typeof owner.caretPositionFromPoint === 'function' ? (owner.caretPositionFromPoint(x, y) ?? undefined) : undefined;
  if (position === undefined) {
    return undefined;
  }
  const range = owner.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}
