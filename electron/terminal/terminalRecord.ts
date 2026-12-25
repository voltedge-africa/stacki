// What the server keeps of a terminal beside its shell (openspec client-weight 5.2; shared/ipc/terminalView.ts is the
// contract). Two things: the output itself, every character of it, as text in blocks; and a terminal with no screen
// (@xterm/headless) that is fed the same output, so the server knows what a view would show and can write it out for a
// page to build one from. That terminal holds the lines a view holds; the text holds them all.
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { IMarker, Terminal } from '@xterm/headless';
import { assert } from '../../shared/core/assert';
import { TERMINAL_VIEW_LINES, type TerminalPage, type TerminalScreenState, type TerminalShown } from '../../shared/ipc/terminalView';

/** The size of one stored block and of one page read: how the output is cut, not how much of it is kept. */
const TERMINAL_PAGE_CHARS = 64 * 1024;

export interface ScreenModules {
  readonly Terminal: typeof Terminal;
  readonly SerializeAddon: typeof SerializeAddon;
}

let screens: Promise<ScreenModules> | undefined;

/** Loaded with the first terminal, not with the server. */
export function loadScreens(): Promise<ScreenModules> {
  screens ??= Promise.all([import('@xterm/headless'), import('@xterm/addon-serialize')]).then(([headless, serialize]) => ({
    Terminal: headless.Terminal,
    SerializeAddon: serialize.SerializeAddon,
  }));
  return screens;
}

export interface RecordVoice {
  /** An answer the program in the terminal asked for while no view is there to give it. */
  readonly answer: (data: string) => void;
  readonly titled: (title: string) => void;
}

/** Output in the order it came, cut into blocks so that a read from anywhere copies only what it returns. */
class OutputLog {
  private readonly blocks: string[] = [];
  private stored = 0;

  public get length(): number {
    return this.stored;
  }

  public append(data: string): void {
    let taken = 0;
    while (taken < data.length) {
      const room = TERMINAL_PAGE_CHARS - (this.stored % TERMINAL_PAGE_CHARS);
      const part = data.slice(taken, taken + room);
      if (room === TERMINAL_PAGE_CHARS) {
        this.blocks.push(part);
      } else {
        this.blocks[this.blocks.length - 1] += part;
      }
      taken += part.length;
      this.stored += part.length;
    }
  }

  // Every block but the last is full, so a number says which block it is in.
  public slice(from: number, to: number): string {
    const parts: string[] = [];
    for (let at = from; at < to;) {
      const start = at % TERMINAL_PAGE_CHARS;
      const part = this.blocks[Math.floor(at / TERMINAL_PAGE_CHARS)]?.slice(start, start + (to - at)) ?? '';
      assert(part !== '', 'OutputLog.slice: within what was printed');
      parts.push(part);
      at += part.length;
    }
    return parts.join('');
  }
}

export class TerminalRecord {
  private readonly log = new OutputLog();
  private readonly screen: Terminal;
  private readonly serializer: SerializeAddon;
  /** Whether a page has this terminal's view: it gets the output, and answers the program. */
  private viewed = true;
  private heldFrom = 0;
  /** How far the screen has parsed the output. */
  private parsed = 0;
  /** The cursor's line when the view was let go. */
  private anchor: IMarker | undefined;
  private viewport: IMarker | undefined;
  private title: string | undefined;
  private exitCode: number | undefined;
  /** Questions of the screen that wait for it to have parsed; answered with nothing when the record goes first. */
  private readonly waiting = new Set<() => void>();

  public constructor(modules: ScreenModules, size: { readonly cols: number; readonly rows: number }, voice: RecordVoice) {
    this.screen = new modules.Terminal({ cols: size.cols, rows: size.rows, scrollback: TERMINAL_VIEW_LINES, allowProposedApi: true });
    this.serializer = new modules.SerializeAddon();
    this.screen.loadAddon(this.serializer);
    const unviewed = (): boolean => !this.viewed && this.parsed >= this.heldFrom;
    this.screen.onData((data) => {
      if (unviewed()) {
        voice.answer(data);
      }
    });
    this.screen.onTitleChange((title) => {
      this.title = title;
      if (unviewed()) {
        voice.titled(title);
      }
    });
  }

  /**
   * Keeps what the shell printed. Returns the number it reaches when a view is to be sent it; otherwise undefined, and
   * `taken` runs once the screen has it, which is what counts as read.
   */
  public output(data: string, taken: () => void): number | undefined {
    this.log.append(data);
    const at = this.log.length;
    const sent = this.viewed;
    this.screen.write(data, () => {
      this.parsed = at;
      if (!sent) {
        taken();
      }
    });
    return sent ? at : undefined;
  }

  public exited(exitCode: number): void {
    this.exitCode = exitCode;
  }

  public resize(cols: number, rows: number): void {
    // After what was printed for the old size.
    this.screen.write('', () => this.screen.resize(cols, rows));
  }

  public hold(): void {
    if (!this.viewed) {
      return;
    }
    this.viewed = false;
    this.heldFrom = this.log.length;
    this.forgetPlace();
    this.screen.write('', () => {
      this.anchor = this.screen.registerMarker(0);
    });
  }

  /** The view let go was scrolled up: its first line was this far above the cursor. */
  public async keepPlace(linesAboveCursor: number): Promise<boolean> {
    const kept = await this.afterParsing(() => {
      const buffer = this.screen.buffer.active;
      if (this.anchor === undefined || this.viewed) {
        return false;
      }
      this.viewport = this.screen.registerMarker(this.anchor.line - linesAboveCursor - (buffer.baseY + buffer.cursorY));
      return true;
    });
    return kept === true;
  }

  /** The view is wanted again. With `from`, the page kept its screen and wants only what it has not had. */
  public async show(from?: number): Promise<TerminalShown | undefined> {
    if (from !== undefined) {
      const start = Math.min(from, this.log.length);
      return this.viewedFrom(start, undefined);
    }
    const end = this.log.length;
    // Captured inside the screen's own callback: by the next turn it may have parsed more.
    return this.afterParsing(() => this.viewedFrom(end, this.capture()));
  }

  public read(from: number): TerminalPage {
    const start = Math.min(from, this.log.length);
    const next = Math.min(this.log.length, start + TERMINAL_PAGE_CHARS);
    return { data: this.log.slice(start, next), next, end: this.log.length };
  }

  public async state(): Promise<TerminalScreenState | undefined> {
    return this.afterParsing(() => {
      const buffer = this.screen.buffer.active;
      return {
        cursor: { x: buffer.cursorX, y: buffer.cursorY },
        alternate: buffer.type === 'alternate',
        cols: this.screen.cols,
        rows: this.screen.rows,
        at: this.parsed,
        ...(this.exitCode === undefined ? {} : { exitCode: this.exitCode }),
      };
    });
  }

  public dispose(): void {
    this.screen.dispose();
    for (const give of this.waiting) {
      give();
    }
    this.waiting.clear();
  }

  private capture(): TerminalShown['screen'] {
    const viewport = this.viewport;
    return {
      text: this.serializer.serialize(),
      cols: this.screen.cols,
      rows: this.screen.rows,
      // A line that has left the view's lines leaves the view at its top.
      ...(viewport === undefined ? {} : { viewportLine: Math.max(0, viewport.line) }),
    };
  }

  private viewedFrom(start: number, screen: TerminalShown['screen']): TerminalShown {
    this.viewed = true;
    this.forgetPlace();
    const at = this.log.length;
    return { screen, after: this.log.slice(start, at), at, ...(this.title === undefined ? {} : { title: this.title }) };
  }

  private forgetPlace(): void {
    this.anchor?.dispose();
    this.viewport?.dispose();
    this.anchor = undefined;
    this.viewport = undefined;
  }

  private afterParsing<Value>(ask: () => Value): Promise<Value | undefined> {
    return new Promise((resolve) => {
      const gone = (): void => resolve(undefined);
      this.waiting.add(gone);
      this.screen.write('', () => {
        this.waiting.delete(gone);
        resolve(ask());
      });
    });
  }
}
