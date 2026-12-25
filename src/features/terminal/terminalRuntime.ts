// One terminal tab: xterm on screen, a shell in main behind it.
//
// A tab nobody sees keeps no terminal. Xterm costs the page its DOM and 12 bytes a cell, so 10,000 lines of 120
// columns are 16 MB a tab. Hidden for PARK_AFTER_MS, a tab's buffer is written out as text (the characters, their
// colors, the modes and the cursor), the server holds it and what the shell prints after (electron/terminal/
// heldTerminals.ts), and xterm is let go. Showing the tab builds it again from what the server holds, at the line it was
// scrolled to. No line is lost: the server keeps as many as the visible terminal does. A terminal that a full-screen
// program has keeps its xterm, because text cannot restore all such a program set (terminalSleep.ts).
//
// A window that reloads starts on an empty terminal: what the server holds belongs to the tab that handed it over.
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/xterm';
import { assert } from '../../../shared/core/assert';
import {
  acknowledgeTerminalData,
  holdTerminal,
  keepTerminal,
  onTerminalData,
  onTerminalExit,
  onTerminalTitle,
  resizeTerminal,
  sendTerminalInput,
  showTerminal,
  startTerminal,
} from './terminalBridge';
import { installTerminalInteractions } from './terminalInteractions';
import { keptText, maySleep, type SleepingTerminal } from './terminalSleep';

const SCROLLBACK_LINES_MAX = 10_000;
const SCROLL_BOTTOM_SLACK_LINES = 2;
/** How long a tab is hidden before its terminal is handed over: longer than a glance at another tab. */
const PARK_AFTER_MS = 5_000;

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
  /**
   * Where the tab's text is. `here`: in this page's xterm. `parking`: still here, while the server starts to hold its
   * output. `parked`: with the server. `waking`: on its way back.
   */
  private view: 'here' | 'parking' | 'parked' | 'waking' = 'here';
  /** The text of a parked tab whose server could not take it. */
  private unkept: SleepingTerminal | undefined;
  /** Output that arrived while the text was on its way back: written after it. */
  private readonly queued: string[] = [];
  private shown = true;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;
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
      clearTimeout(this.parkTimer);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      removeInteractions();
      this.removeBridgeListeners();
      this.removeBridgeListeners = () => undefined;
      this.letGo();
    };
  }

  /** Whether the tab is on screen: a hidden one is handed to the server, and comes back as it is shown. */
  public setVisibility(visibility: 'shown' | 'hidden'): void {
    this.shown = visibility === 'shown';
    if (!this.shown) {
      this.parkLater();
      return;
    }
    clearTimeout(this.parkTimer);
    if (this.view === 'parked') {
      void this.wake();
    } else if (!this.terminal?.element) {
      this.initialize();
    }
  }

  private parkLater(): void {
    clearTimeout(this.parkTimer);
    if (!this.shown && !this.disposed && this.terminal !== undefined && this.view === 'here') {
      this.parkTimer = setTimeout(() => void this.park(), PARK_AFTER_MS);
    }
  }

  private async park(): Promise<void> {
    const terminal = this.terminal;
    const serializeAddon = this.serializeAddon;
    if (this.shown || this.disposed || this.view !== 'here' || terminal === undefined || serializeAddon === undefined) {
      return;
    }
    if (this.process.kind !== 'ready' || !maySleep(terminal)) {
      this.parkLater();
      return;
    }
    this.view = 'parking';
    const held = await holdTerminal(this.options.terminalId);
    // Everything the server sent is here by the time it answers; this waits for xterm to have it too.
    await new Promise<void>((resolve) => this.write(terminal, '', resolve));
    if (this.disposed) {
      return;
    }
    if (!held.ok || !held.value.ok) {
      this.view = 'here';
      this.parkLater();
      return;
    }
    if (this.shown || !maySleep(terminal)) {
      await this.takeBack(terminal);
      return;
    }
    const kept = keptText(terminal, serializeAddon);
    this.letGo();
    const answer = await keepTerminal(this.options.terminalId, kept);
    if (!answer.ok || !answer.value.ok) {
      console.warn('[terminal] the server did not keep a hidden terminal');
      this.unkept = kept;
    }
    // Only now may the tab ask for it back: asked sooner, the server would not have the text yet.
    this.view = 'parked';
    if (this.shown && !this.disposed) {
      await this.wake();
    }
  }

  // Parking that stops before the terminal was let go: the output the server collected meanwhile is written after all.
  private async takeBack(terminal: Terminal): Promise<void> {
    this.view = 'waking';
    const answer = await showTerminal(this.options.terminalId);
    if (this.disposed) {
      return;
    }
    if (answer.ok && answer.value.ok) {
      this.write(terminal, answer.value.after);
    }
    this.arrived(terminal);
  }

  private async wake(): Promise<void> {
    if (this.view !== 'parked') {
      return;
    }
    this.view = 'waking';
    const answer = await showTerminal(this.options.terminalId);
    if (this.disposed) {
      return;
    }
    const shown = answer.ok && answer.value.ok ? answer.value : undefined;
    const screen = shown?.screen ?? this.unkept;
    this.unkept = undefined;
    const terminal = this.create(screen);
    if (screen !== undefined) {
      // Before the callbacks are installed, so nothing in the old text is answered or announced a second time.
      this.write(terminal, screen.text, () => {
        if (screen.viewportLine !== undefined) {
          terminal.scrollToLine(screen.viewportLine);
        }
      });
    }
    this.installTerminalCallbacks(terminal);
    if (shown !== undefined) {
      this.write(terminal, shown.after);
    }
    this.arrived(terminal);
    this.initialize();
  }

  private arrived(terminal: Terminal): void {
    this.view = 'here';
    for (const data of this.queued.splice(0)) {
      this.write(terminal, data);
    }
    this.parkLater();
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

  // Puts the terminal on screen: made on the first time, or one built again out of sight.
  private initialize(): void {
    if (this.terminal?.element || this.disposed || this.view !== 'here') {
      return;
    }
    const host = this.options.host;
    if (host.offsetWidth === 0 || host.offsetHeight === 0) {
      return;
    }
    let terminal = this.terminal;
    if (terminal === undefined) {
      terminal = this.create(undefined);
      this.installTerminalCallbacks(terminal);
      this.installBridgeListeners();
    }
    this.open(terminal, host);
  }

  // Made at the size its text was written at; the fit that follows wraps the lines anew, as any resize does.
  private create(size: { readonly cols: number; readonly rows: number } | undefined): Terminal {
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace",
      theme: TERMINAL_THEME,
      scrollback: SCROLLBACK_LINES_MAX,
      ...(size === undefined ? {} : { cols: size.cols, rows: size.rows }),
    });
    const fitAddon = new FitAddon();
    const serializeAddon = new SerializeAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(serializeAddon);
    this.terminal = terminal;
    this.fitAddon = fitAddon;
    this.serializeAddon = serializeAddon;
    return terminal;
  }

  private write(terminal: Terminal, data: string, written: () => void = () => undefined): void {
    try {
      terminal.write(data, written);
    } catch {
      // A queued write may race with xterm disposal.
      written();
    }
  }

  // Output for the terminal as it is now: written, or kept for after the text that is on its way back.
  private receive(data: string, written: () => void): void {
    if (this.terminal === undefined || this.view === 'waking') {
      this.queued.push(data);
      written();
      return;
    }
    this.write(this.terminal, data, written);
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

  // For the tab's life, not the terminal's: a parked tab has a title to change and an end to report.
  private installBridgeListeners(): void {
    const removeData = onTerminalData(({ id, data }) => {
      if (id !== this.options.terminalId || this.disposed) {
        return;
      }
      this.receive(data, () => acknowledgeTerminalData(id, data.length));
    });
    const removeExit = onTerminalExit(({ id, exitCode }) => {
      if (id !== this.options.terminalId || this.disposed) {
        return;
      }
      const code = exitCode === 0 ? '' : ` with code ${exitCode}`;
      this.receive(`\r\n\x1b[90m[process exited${code}]\x1b[0m\r\n`, () => undefined);
    });
    const removeTitle = onTerminalTitle(({ id, title }) => {
      if (id === this.options.terminalId && !this.disposed) {
        this.options.titleChanged(title);
      }
    });
    this.removeBridgeListeners = () => {
      removeData();
      removeExit();
      removeTitle();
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
