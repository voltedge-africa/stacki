// Finding the windows of a terminal's older output (terminalHistoryView.ts draws them). The server keeps every
// character (shared/ipc/terminalView.ts); a window is the part of it shown at once, cut at line ends so that it starts
// and ends where a line does. A line longer than a window is cut where the window is: a page of it, not a limit.

/** One page of the output starting at `from`; empty when there is no more, or the terminal has gone. */
export type ReadOutput = (from: number) => Promise<string>;

export interface OutputWindow {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface WindowSize {
  readonly lines: number;
  readonly chars: number;
}

/** How much is asked of the server at a step back; what one of its pages holds. */
const STEP_CHARS = 64 * 1024;

async function between(read: ReadOutput, from: number, to: number): Promise<string> {
  const parts: string[] = [];
  for (let at = from; at < to;) {
    const page = (await read(at)).slice(0, to - at);
    if (page === '') {
      break;
    }
    parts.push(page);
    at += page.length;
  }
  return parts.join('');
}

/** Where the `lines`th line feed from the end of `text` stands, not counting one that ends it; -1 with fewer. */
function lineFeedFromEnd(text: string, lines: number): number {
  let at = text.length - 1;
  for (let found = 0; found < lines; found += 1) {
    at = at > 0 ? text.lastIndexOf('\n', at - 1) : -1;
    if (at < 0) {
      return -1;
    }
  }
  return at;
}

/** The window that ends at `stop`: at most `lines` lines and `chars` characters before it. */
export async function windowBefore(read: ReadOutput, stop: number, { lines, chars }: WindowSize): Promise<OutputWindow> {
  let from = stop;
  let text = '';
  let cut = -1;
  while (from > 0 && cut < 0 && text.length < chars) {
    const back = Math.max(0, from - STEP_CHARS);
    text = (await between(read, back, from)) + text;
    from = back;
    cut = lineFeedFromEnd(text, lines);
  }
  if (cut < 0 || text.length - (cut + 1) > chars) {
    // Cut by its size: from the first line that starts inside it, when one does.
    const oldest = Math.max(0, text.length - chars);
    const next = text.indexOf('\n', oldest);
    cut = oldest === 0 && from === 0 ? -1 : next >= 0 && next < text.length - 1 ? next : oldest - 1;
  }
  return { from: from + cut + 1, to: stop, text: text.slice(cut + 1) };
}

/** The window that starts at `from`: at most `lines` lines and `chars` characters, and nothing past `limit`. */
export async function windowAfter(read: ReadOutput, from: number, { lines, chars, limit }: WindowSize & { readonly limit: number }): Promise<OutputWindow> {
  let text = '';
  let end = 0;
  for (let found = 0; found < lines;) {
    const next = text.indexOf('\n', end);
    if (next >= 0) {
      end = next + 1;
      found += 1;
      continue;
    }
    const at = from + text.length;
    const more = at < Math.min(limit, from + chars) ? await between(read, at, Math.min(at + STEP_CHARS, limit, from + chars)) : '';
    if (more === '') {
      // Out of room: up to the last line that ends inside, unless the window reaches the limit or holds one long line.
      end = at >= limit || end === 0 ? text.length : end;
      break;
    }
    text += more;
  }
  return { from, to: from + end, text: text.slice(0, end) };
}
