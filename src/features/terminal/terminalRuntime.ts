// One terminal tab: xterm on screen, a shell in main behind it.
//
// A tab nobody sees sleeps. Xterm keeps its scrollback as cells, 12 bytes each whether anything is written in them, so
// 10,000 lines of 120 columns are 16 MB a tab, for as long as the tab is open. Hidden and quiet for SLEEP_AFTER_MS, a
// tab's buffer is written out as text (about a megabyte: the characters, their colors, the modes and the cursor), and
// xterm is let go. Showing the tab, or anything its shell prints, builds xterm again from that text. No line is lost:
// the limit on lines is the same 10,000 awake or asleep (test/renderer/terminal/terminalSleep.test.ts).
//
// The scrollback lives here and nowhere else: main passes a shell's output on and keeps none of it. A window that
// reloads, or a second browser on the same server, therefore starts on an empty terminal. For the server to hold it,
// main would keep each shell's last lines itself (xterm's headless build does this in Node, 10,000 lines at the same
// 16 MB, or as text between uses), answer a tab that attaches with the text and the size it was written at before
// streaming what follows, and settle whose size wins when two windows show one shell. Then a hidden tab could drop its
// buffer here outright, and this file's sleeping text would move there.
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/xterm';
import { assert } from '../../../shared/core/assert';
import { acknowledgeTerminalData, onTerminalData, onTerminalExit, resizeTerminal, sendTerminalInput, startTerminal } from './terminalBridge';
import { installTerminalInteractions } from './terminalInteractions';
import { keptText, maySleep, type SleepingTerminal } from './terminalSleep';

const SCROLLBACK_LINES_MAX = 10_000;
const SCROLL_BOTTOM_SLACK_LINES = 2;
/** How long a tab is hidden, and its shell silent, before its buffer is put away: longer than a glance at another tab. */
const SLEEP_AFTER_MS = 30_000;

const TERMINAL_THEME = {
  background: '#111111',
  foreground: '#f5f5f5',
  cursor: '#f5f5f5',
  cursorAccent: '#111111',
  selectionBackground: 'rgba(0, 153, 255, 0.30)',
  black: '#3f3f3f',
  red: '#ff453a',
  green: '#30c158',
  yellow: '#ffd60a',
  blue: '#0099ff',
  magenta: '#bf5af2',
  cyan: '#5ac8fa',
  white: '#d4d4d4',
  brightBlack: '#6b6b6b',
  brightRed: '#ff6961',
  brightGreen: '#63d97f',
  brightYellow: '#ffe45c',
  brightBlue: '#4db8ff',
  brightMagenta: '#d68cf5',
  brightCyan: '#8adcfb',
  brightWhite: '#ffffff',
} as const;

interface TerminalDimensions {
  readonly cols: number;
  readonly rows: number;
}

type ProcessState = { readonly kind: 'idle' | 'starting' | 'failed' } | { readonly kind: 'ready'; readonly size: TerminalDimensions };

interface TerminalRuntimeOptions {
  readonly host: HTMLDivElement;
  readonly terminalId: string;
  readonly projectPath: string;
  readonly autoLaunch: () => string;
  readonly titleChanged: (title: string) => void;
  readonly scrolled: (up: boolean) => void;
}

export class TerminalRuntime {
  private terminal: Terminal | undefined;
  private fitAddon: FitAddon | undefined;
  private serializeAddon: SerializeAddon | undefined;
  /** What the terminal held when it went to sleep; undefined while it is awake, and before it first was. */
  private asleep: SleepingTerminal | undefined;
  private shown = true;
  private sleepTimer: ReturnType<typeof setTimeout> | undefined;
  /** Writes xterm has not parsed yet: a buffer is put away only when all of them are in it. */
  private writesPending = 0;
  private ready = false;
  private disposed = false;
  private process: ProcessState = { kind: 'idle' };
  private removeBridgeListeners: () => void = () => undefined;

  public constructor(private readonly options: TerminalRuntimeOptions) {}

  public mount(): () => void {
    assert(!this.disposed, 'A disposed terminal runtime cannot mount');
    assert(this.terminal === undefined, 'A terminal runtime can mount only once');
    const removeInteractions = installTerminalInteractions({
      host: this.options.host,
      terminalId: this.options.terminalId,
      terminal: () => this.terminal,
      disposed: () => this.disposed,
    });
    const observer = new ResizeObserver(() => {
      if (this.terminal?.element) {
        this.fit();
      } else {
        this.initialize();
      }
    });
    const resize = (): void => this.fit();
    observer.observe(this.options.host);
    window.addEventListener('resize', resize);
    this.initialize();
    return () => {
      this.disposed = true;
      clearTimeout(this.sleepTimer);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      removeInteractions();
      this.removeBridgeListeners();
      this.removeBridgeListeners = () => undefined;
      this.letGo();
      this.asleep = undefined;
    };
  }

  /** Whether the tab is on screen: a hidden one may sleep, and wakes as it is shown. */
  public setVisibility(visibility: 'shown' | 'hidden'): void {
    this.shown = visibility === 'shown';
    if (this.shown) {
      clearTimeout(this.sleepTimer);
      if (!this.terminal?.element) {
        this.initialize();
      }
    } else {
      this.sleepLater();
    }
  }

  // Starts the wait over: whatever just happened, the tab is quiet from now.
  private sleepLater(): void {
    clearTimeout(this.sleepTimer);
    if (!this.shown && !this.disposed && this.terminal !== undefined) {
      this.sleepTimer = setTimeout(() => this.sleep(), SLEEP_AFTER_MS);
    }
  }

  private sleep(): void {
    const terminal = this.terminal;
    const serializeAddon = this.serializeAddon;
    if (this.shown || this.disposed || terminal === undefined || serializeAddon === undefined) {
      return;
    }
    if (this.writesPending > 0 || this.process.kind !== 'ready' || !maySleep(terminal)) {
      this.sleepLater();
      return;
    }
    this.asleep = keptText(terminal, serializeAddon);
    this.letGo();
  }

  private letGo(): void {
    this.terminal?.dispose();
    this.terminal = undefined;
    this.fitAddon = undefined;
    this.serializeAddon = undefined;
    this.ready = false;
  }

  public fit(): void {
    const terminal = this.terminal;
    const fitAddon = this.fitAddon;
    if (!this.ready || !terminal || !fitAddon) {
      return;
    }
    if (this.options.host.offsetWidth === 0 || this.options.host.offsetHeight === 0) {
      return;
    }
    let dimensions: TerminalDimensions | undefined;
    try {
      fitAddon.fit();
      dimensions = fitAddon.proposeDimensions();
    } catch {
      // Xterm can reject a fit between layout and paint; its observer retries.
      return;
    }
    if (!dimensions) {
      return;
    }
    if (dimensions.cols <= 0 || dimensions.rows <= 0) {
      return;
    }
    assert(Number.isSafeInteger(dimensions.cols), 'Terminal column count must be an integer');
    assert(Number.isSafeInteger(dimensions.rows), 'Terminal row count must be an integer');
    this.synchronizeSize(terminal, dimensions);
  }

  private synchronizeSize(terminal: Terminal, dimensions: TerminalDimensions): void {
    switch (this.process.kind) {
      case 'idle':
        this.startProcess(terminal, dimensions);
        return;
      case 'starting':
      case 'failed':
        return;
      case 'ready':
        if (dimensions.cols === this.process.size.cols) {
          if (dimensions.rows === this.process.size.rows) {
            return;
          }
        }
        this.process = { kind: 'ready', size: dimensions };
        void resizeTerminal(this.options.terminalId, dimensions.cols, dimensions.rows);
        return;
    }
  }

  public focus(): void {
    this.terminal?.focus();
  }

  public scrollToBottom(): void {
    this.terminal?.scrollToBottom();
  }

  // Puts the terminal on screen: made on the first time and after a sleep, or one already awake out of sight.
  private initialize(): void {
    if (this.terminal?.element || this.disposed) {
      return;
    }
    const host = this.options.host;
    if (host.offsetWidth === 0 || host.offsetHeight === 0) {
      return;
    }
    this.open(this.wake(), host);
  }

  /** The terminal, awake: as it is, or made new with everything it held when it went to sleep. */
  private wake(): Terminal {
    if (this.terminal !== undefined) {
      return this.terminal;
    }
    const kept = this.asleep;
    this.asleep = undefined;
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace",
      theme: TERMINAL_THEME,
      scrollback: SCROLLBACK_LINES_MAX,
      // Written back at the size it was written at; the fit that follows wraps the lines anew, as any resize does.
      ...(kept === undefined ? {} : { cols: kept.cols, rows: kept.rows }),
    });
    const fitAddon = new FitAddon();
    const serializeAddon = new SerializeAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(serializeAddon);
    this.terminal = terminal;
    this.fitAddon = fitAddon;
    this.serializeAddon = serializeAddon;
    if (kept !== undefined) {
      // Before the callbacks are installed, so nothing in the old text is answered or announced a second time.
      this.write(terminal, kept.text, () => terminal.scrollToLine(kept.viewportLine));
    }
    this.installTerminalCallbacks(terminal);
    if (kept === undefined) {
      this.installBridgeListeners();
    }
    return terminal;
  }

  private write(terminal: Terminal, data: string, written: () => void = () => undefined): void {
    this.writesPending += 1;
    try {
      terminal.write(data, () => {
        this.writesPending -= 1;
        written();
      });
    } catch {
      // A queued write may race with xterm disposal.
      this.writesPending -= 1;
    }
  }

  private open(terminal: Terminal, host: HTMLDivElement): void {
    try {
      terminal.open(host);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (this.disposed) {
            return;
          }
          this.ready = true;
          this.fit();
          terminal.focus();
        });
      });
    } catch {
      // A failed renderer must not start a shell with unmeasured dimensions.
    }
  }

  private installTerminalCallbacks(terminal: Terminal): void {
    terminal.onData((data) => sendTerminalInput(this.options.terminalId, data));
    terminal.onTitleChange((title) => {
      if (!this.disposed) {
        this.options.titleChanged(title);
      }
    });
    terminal.onScroll(() => {
      const buffer = terminal.buffer.active;
      this.options.scrolled(buffer.baseY - buffer.viewportY > SCROLL_BOTTOM_SLACK_LINES);
    });
  }

  // For the tab's life, not the terminal's: what the shell prints wakes a sleeping one, which is what answers a program
  // that asks the terminal something.
  private installBridgeListeners(): void {
    const removeData = onTerminalData(({ id, data }) => {
      if (id !== this.options.terminalId || this.disposed) {
        return;
      }
      this.write(this.wake(), data, () => acknowledgeTerminalData(id, data.length));
      this.sleepLater();
    });
    const removeExit = onTerminalExit(({ id, exitCode }) => {
      if (id !== this.options.terminalId || this.disposed) {
        return;
      }
      const code = exitCode === 0 ? '' : ` with code ${exitCode}`;
      this.write(this.wake(), `\r\n\x1b[90m[process exited${code}]\x1b[0m\r\n`);
      this.sleepLater();
    });
    this.removeBridgeListeners = () => {
      removeData();
      removeExit();
    };
  }

  private startProcess(terminal: Terminal, dimensions: TerminalDimensions): void {
    assert(this.process.kind === 'idle', 'A terminal process can start only once');
    assert(this.ready, 'The terminal must be laid out before starting its process');
    this.process = { kind: 'starting' };
    // The shell must draw its first prompt using the same grid as xterm. A resize
    // sent before native startup completes can otherwise be rejected and lost.
    void startTerminal({
      id: this.options.terminalId,
      cwd: this.options.projectPath,
      autoLaunch: this.options.autoLaunch(),
      ...dimensions,
    }).then((result) => {
      if (this.disposed) {
        return;
      }
      if (!result.ok) {
        this.process = { kind: 'failed' };
        terminal.writeln(`\r\n\x1b[31mFailed to start terminal: ${result.error}\x1b[0m\r\n`);
      } else if (!result.value.ok) {
        this.process = { kind: 'failed' };
        terminal.writeln(`\r\n\x1b[31m${result.value.error}\x1b[0m\r\n`);
      } else {
        this.process = { kind: 'ready', size: dimensions };
        // Layout may change during native startup. Reconcile it without waiting
        // for the user to resize the window again.
        this.fit();
      }
    });
  }
}
