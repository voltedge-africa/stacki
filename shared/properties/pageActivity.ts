// A frame's word to the page that holds it that a person is using the frame: moving the pointer over the canvas,
// typing into it, scrolling it. The page cannot see any of that itself (an event inside a frame never reaches the
// document around it), and it has to know: a page nobody has touched for a while lets go of what it holds only for
// interaction (src/lib/pageIdle.ts), and a person reading the canvas with the pointer is using it.
//
// The frame says it at most once per PAGE_ACTIVITY_REPORT_MS, however much is going on, and says nothing about what
// was done. A site's own script could say it too: all it gains is a page that stays awake.

export const PAGE_ACTIVITY_MESSAGE = 'avb:activity';

/** The least time between two reports from one frame: far under the page's idle limit, far over an event's rate. */
export const PAGE_ACTIVITY_REPORT_MS = 1_000;

export function isPageActivity(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'type' in input && input.type === PAGE_ACTIVITY_MESSAGE;
}
