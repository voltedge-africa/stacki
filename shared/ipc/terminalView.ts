// A terminal's view is something a page has or has not: the shell and everything it printed stay on the server
// (electron/terminal/terminalRecord.ts), so a page can let a view go and build it again, in itself or in the page that
// replaced it.
//
// Every place in the output has a number: the count of characters (UTF-16 units) printed before it since the shell
// started. It only grows, nothing is ever thrown away, and a resize does not move it.
//
//   terminal:read  {id, from}   what was printed from `from`, one page at a time; ask again from `next` until `end`.
//   terminal:state {id}         where the cursor is, and whether a full-screen program has the screen.
//   terminal:hold  {id}         the page is letting its view go: nothing more is sent, the shell runs on.
//   terminal:keep  {id, linesAboveCursor}   said after `hold` by a view that was scrolled up, so it comes back there.
//   terminal:show  {id, from?}  the view is wanted: its screen as text to write into an empty terminal (or, with
//                               `from`, only what was printed since, for a view that was kept), and `at`, the number
//                               the text reaches. Output is sent again from here. A view further behind than the server
//                               keeps in memory is given the screen whatever it asked: it must take `screen` if present.
//   terminal:data  {id, data, at}           `at` is the number `data` reaches.
//
// To follow a terminal without missing or repeating anything: listen to `terminal:data` first, then ask `terminal:show`
// (from the last number read), and pass every event through `unseenText` with the number reached so far.

/** How many lines above the screen a view holds. The server keeps the output whole; this is what a view draws of it. */
export const TERMINAL_VIEW_LINES = 10_000;

export interface TerminalChunk {
  readonly data: string;
  /** The number this chunk reaches. */
  readonly at: number;
}

export interface TerminalPage {
  readonly data: string;
  /** Where the following page starts. */
  readonly next: number;
  /** Everything printed so far: equal to `next` when there is no more. */
  readonly end: number;
}

export interface TerminalScreenState {
  /** Column and row on the screen, from its top left. */
  readonly cursor: { readonly x: number; readonly y: number };
  /** A full-screen program (an editor, a pager) has the terminal: its view should not be let go. */
  readonly alternate: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly at: number;
  /** The shell's exit code once it has ended. */
  readonly exitCode?: number | undefined;
}

interface TerminalScreen {
  readonly text: string;
  readonly cols: number;
  readonly rows: number;
  /** The first line on screen of a view left scrolled up; absent for one that follows its output. */
  readonly viewportLine?: number | undefined;
}

export interface TerminalShown {
  /** Absent when `from` was given and near enough: the page still has its own screen. */
  readonly screen: TerminalScreen | undefined;
  /** Printed after `screen` (or after `from`). */
  readonly after: string;
  readonly at: number;
  /** The title the program last set. */
  readonly title?: string | undefined;
}

/** The part of `chunk` that reaches past `at`. */
export function unseenText(chunk: TerminalChunk, at: number): string {
  return chunk.at <= at ? '' : chunk.data.slice(Math.max(0, chunk.data.length - (chunk.at - at)));
}
