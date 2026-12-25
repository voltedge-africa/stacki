// What a terminal printed before the lines its view draws (terminalRuntime.ts draws the last TERMINAL_VIEW_LINES).
// Scrolling up past the top of the view lays a second, read-only terminal over it with a window of the older output,
// fetched from the server as it is scrolled; scrolling down past its end returns to the live view. The page holds one
// window at a time, however much was printed, and lets it go on leaving.
//
// A window is the output replayed from the start of a line, so a colour set before it is not carried into it.
import type { Terminal } from '@xterm/xterm';
import { TERMINAL_VIEW_LINES } from '../../../shared/ipc/terminalView';
import { readTerminal } from './terminalBridge';
import { windowAfter, windowBefore, type OutputWindow, type ReadOutput } from './terminalHistory';

const WINDOW = { lines: 4_000, chars: 512 * 1024 } as const;
// Sequences that would take a replayed window's lines away: another screen, and clearing what has scrolled past.
const ERASING = /\x1b\[\?(?:47|1047|1049)[hl]|\x1b\[3J|\x1bc/g;

interface HistoryOptions {
  readonly host: HTMLElement;
  readonly terminalId: string;
  readonly live: () => Terminal | undefined;
  /** A terminal dressed as the live one, with room for `scrollback` lines. */
  readonly create: (size: { readonly cols: number; readonly rows: number; readonly scrollback: number }) => Terminal;
  /** Whether older output is on screen, for the button that returns to the newest. */
  readonly shown: (open: boolean) => void;
}

interface Overlay {
  readonly element: HTMLDivElement;
  readonly terminal: Terminal;
  readonly window: OutputWindow;
  /** Where the live view's first line starts: nothing newer is older output. */
  readonly limit: number;
}

export class TerminalHistory {
  private overlay: Overlay | undefined;
  /** A window is on its way; the wheel turns many times meanwhile. */
  private busy = false;
  /** Raised by `close`: what was asked for before it is no longer wanted. */
  private turn = 0;

  public constructor(private readonly options: HistoryOptions) {
    options.host.addEventListener('wheel', this.onWheel, { capture: true, passive: true });
    options.host.addEventListener('keydown', this.onKey, { capture: true });
  }

  public dispose(): void {
    this.close();
    this.options.host.removeEventListener('wheel', this.onWheel, { capture: true });
    this.options.host.removeEventListener('keydown', this.onKey, { capture: true });
  }

  public close(): void {
    this.turn += 1;
    this.busy = false;
    const overlay = this.overlay;
    if (overlay === undefined) {
      return;
    }
    this.overlay = undefined;
    overlay.terminal.dispose();
    overlay.element.remove();
    this.options.shown(false);
  }

  private readonly onWheel = (event: WheelEvent): void => {
    const overlay = this.overlay;
    if (this.busy || event.deltaY === 0) {
      return;
    }
    if (overlay === undefined) {
      const live = this.options.live();
      const buffer = live?.buffer.active;
      // Older output exists only once the view is full.
      if (event.deltaY < 0 && live && buffer?.type === 'normal' && buffer.viewportY === 0 && buffer.baseY >= TERMINAL_VIEW_LINES) {
        void this.during((turn) => this.enter(live, turn));
      }
      return;
    }
    const buffer = overlay.terminal.buffer.active;
    if (event.deltaY < 0 && buffer.viewportY === 0 && overlay.window.from > 0) {
      void this.during((turn) => this.older(overlay, turn));
    } else if (event.deltaY > 0 && buffer.viewportY >= buffer.baseY) {
      void this.during((turn) => this.newer(overlay, turn));
    }
  };

  // Typing goes to the shell, so it goes back to where the shell is; scrolling keys stay.
  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.overlay !== undefined && !event.shiftKey && event.key !== 'Control' && event.key !== 'Meta' && !event.ctrlKey && !event.metaKey) {
      this.close();
      this.options.live()?.focus();
    }
  };

  private async during(step: (turn: number) => Promise<void>): Promise<void> {
    this.busy = true;
    const turn = this.turn;
    try {
      await step(turn);
    } finally {
      if (turn === this.turn) {
        this.busy = false;
      }
    }
  }

  private readonly read: ReadOutput = async (from) => {
    const answer = await readTerminal(this.options.terminalId, from);
    return answer.ok && answer.value.ok ? answer.value.data : '';
  };

  private async enter(live: Terminal, turn: number): Promise<void> {
    const first = await readTerminal(this.options.terminalId, 0);
    if (!first.ok || !first.value.ok) {
      return;
    }
    // The live view's lines are the output's last: count its own, up to the cursor, wrapped ones as one.
    const buffer = live.buffer.active;
    let lines = 0;
    for (let row = 0; row <= buffer.baseY + buffer.cursorY; row += 1) {
      lines += buffer.getLine(row)?.isWrapped === true ? 0 : 1;
    }
    const newest = await windowBefore(this.read, first.value.end, { lines: lines - 1, chars: Number.POSITIVE_INFINITY });
    const window = await windowBefore(this.read, newest.from, WINDOW);
    if (turn !== this.turn || window.text === '') {
      return;
    }
    const element = document.createElement('div');
    element.className = 'term-history';
    this.options.host.append(element);
    // Rows the window can need: its own lines and those they wrap into.
    const scrollback = WINDOW.lines + Math.ceil(WINDOW.chars / live.cols);
    const terminal = this.options.create({ cols: live.cols, rows: live.rows, scrollback });
    terminal.open(element);
    this.options.shown(true);
    await this.draw({ element, terminal, window, limit: newest.from }, window, 'end');
  }

  // The window before this one, keeping a screen of this one so the eye can follow.
  private async older(overlay: Overlay, turn: number): Promise<void> {
    const kept = await windowAfter(this.read, overlay.window.from, { lines: overlay.terminal.rows, chars: WINDOW.chars / 2, limit: overlay.window.to });
    const window = await windowBefore(this.read, kept.to, WINDOW);
    if (turn === this.turn && window.from < overlay.window.from) {
      await this.draw(overlay, window, 'end');
    }
  }

  private async newer(overlay: Overlay, turn: number): Promise<void> {
    if (overlay.window.to >= overlay.limit) {
      this.close();
      return;
    }
    const kept = await windowBefore(this.read, overlay.window.to, { lines: overlay.terminal.rows, chars: WINDOW.chars / 2 });
    const window = await windowAfter(this.read, kept.from, { ...WINDOW, limit: overlay.limit });
    if (turn === this.turn) {
      await this.draw(overlay, window, 'start');
    }
  }

  private draw(overlay: Overlay, window: OutputWindow, at: 'start' | 'end'): Promise<void> {
    const { terminal } = overlay;
    this.overlay = { ...overlay, window };
    terminal.reset();
    // No cursor: this is not where anything is typed. The last line's end would leave a blank row.
    const text = `\x1b[?25l${window.text.replace(ERASING, '').replace(/\r?\n$/, '')}`;
    return new Promise((resolve) =>
      terminal.write(text, () => {
        if (at === 'start') {
          terminal.scrollToTop();
        } else {
          terminal.scrollToBottom();
        }
        resolve();
      }),
    );
  }
}
