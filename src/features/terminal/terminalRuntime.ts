// One terminal tab: xterm on screen, a shell on the server behind it.
//
// A tab nobody sees keeps no terminal. Xterm costs the page its DOM and 12 bytes a cell, so 10,000 lines of 120
// columns are 16 MB a tab. The server keeps everything the shell printed and a screen of it (electron/terminal/
// terminalRecord.ts), so hidden for PARK_AFTER_MS a tab just lets its xterm go, and builds one again from the server
// when it is shown, at the line it was scrolled to (shared/ipc/terminalView.ts). A terminal that a full-screen program
// has keeps its xterm, because text cannot restore all such a program set (terminalSleep.ts). The view draws the last
// TERMINAL_VIEW_LINES; what came before is scrolled into from the server (terminalHistoryView.ts).
//
// A page that replaced another one (a reload, the return from rest) finds its tabs' shells the same way: a tab asks the
// server for its screen first, and starts a shell only when there is none.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { assert } from '../../../shared/core/assert';
import {
  acknowledgeTerminalData,
  holdTerminal,
  keepTerminal,
  onTerminalData,
  onTerminalTitle,
  resizeTerminal,
  sendTerminalInput,
  showTerminal,
  startTerminal,
} from './terminalBridge';
import { TerminalHistory } from './terminalHistoryView';
import { installTerminalInteractions } from './terminalInteractions';
import { linesAboveCursor, maySleep } from './terminalSleep';
import { TERMINAL_VIEW_LINES, unseenText, type TerminalShown } from '../../../shared/ipc/terminalView';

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

/** What the live view and its older output (terminalHistoryView.ts) look like alike. */
const LOOK = { fontSize: 12, fontFamily: "'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace", theme: TERMINAL_THEME } as const;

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
  /** `new`: a tab opened to run its own command, which must not take over a shell an earlier page left under its id. */
  readonly shell: 'new' | 'any';
  readonly titleChanged: (title: string) => void;
  readonly scrolled: (up: boolean) => void;
}

const mounted = new Set<TerminalRuntime>();

/**
 * Lets every terminal's view go now, shown or not: what the editor does before its page is let go. False when one could
 * not be (a full-screen program has it, or it is still starting): the page must stay then.
 */
export async function putTerminalsAway(): Promise<boolean> {
  const away = await Promise.all([...mounted].map((runtime) => runtime.putAway()));
  return away.every(Boolean);
}

/** For a page that stays after all. */
export function bringTerminalsBack(): void {
  for (const runtime of mounted) {
    runtime.bringBack();
  }
}

export class TerminalRuntime {
  private terminal: Terminal | undefined;
  private fitAddon: FitAddon | undefined;
  /**
   * Where the tab's screen is. `here`: in this page's xterm. `parking`: still here, while the server stops sending.
   * `parked`: only with the server, which is also where a tab not yet looked at starts. `waking`: on its way here.
   */
  private view: 'here' | 'parking' | 'parked' | 'waking' = 'parked';
  /** How far into the shell's output this page has been given (shared/ipc/terminalView.ts). */
  private at = 0;
  /** Output that arrived while the screen was on its way: written after it. */
  private readonly queued: { readonly data: string; readonly at: number }[] = [];
  /** Put away for the whole page's sake: not woken by being on screen. */
  private away = false;
  private fresh: boolean;
  private shown = true;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private disposed = false;
  private process: ProcessState = { kind: 'idle' };
  private removeBridgeListeners: () => void = () => undefined;
  private history: TerminalHistory | undefined;

  public constructor(private readonly options: TerminalRuntimeOptions) {
    this.fresh = options.shell === 'new';
  }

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
    this.history = new TerminalHistory({
      host: this.options.host,
      terminalId: this.options.terminalId,
      live: () => this.terminal,
      create: ({ scrollback, ...size }) => new Terminal({ ...LOOK, ...size, scrollback, disableStdin: true }),
      shown: (open) => this.options.scrolled(open),
    });
    // For the tab's life, not the terminal's: a parked tab still has a title to change.
    this.installBridgeListeners();
    mounted.add(this);
    this.initialize();
    return () => {
      this.disposed = true;
      mounted.delete(this);
      clearTimeout(this.parkTimer);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      removeInteractions();
      this.history?.dispose();
      this.removeBridgeListeners();
      this.removeBridgeListeners = () => undefined;
      this.letGo();
    };
  }

  /** Whether the tab is on screen: a hidden one is handed to the server, and comes back as it is shown. */
  public setVisibility(visibility: 'shown' | 'hidden'): void {
    this.shown = visibility === 'shown';
    if (!this.shown) {
      this.history?.close();
      this.parkLater();
      return;
    }
    clearTimeout(this.parkTimer);
    if (!this.terminal?.element) {
      this.initialize();
    }
  }

  public async putAway(): Promise<boolean> {
    this.away = true;
    clearTimeout(this.parkTimer);
    return this.park({ evenIfShown: true });
  }

  public bringBack(): void {
    this.away = false;
    this.initialize();
  }

  private parkLater(): void {
    clearTimeout(this.parkTimer);
    if (!this.shown && !this.disposed && this.terminal !== undefined && this.view === 'here') {
      this.parkTimer = setTimeout(() => void this.park({ evenIfShown: false }), PARK_AFTER_MS);
    }
  }

  private wanted(): boolean {
    return this.shown && !this.away;
  }

  /** Whether the tab has no view left in this page, or never had one. */
  private async park({ evenIfShown }: { readonly evenIfShown: boolean }): Promise<boolean> {
    const terminal = this.terminal;
    if (this.view === 'parked') {
      return true;
    }
    if (this.disposed || this.view !== 'here' || terminal === undefined || (this.shown && !evenIfShown)) {
      return false;
    }
    // No shell behind it, so nothing the server could give back, and nothing that would be lost.
    if (this.process.kind === 'idle' || this.process.kind === 'failed') {
      return true;
    }
    if (this.process.kind !== 'ready' || !maySleep(terminal)) {
      this.parkLater();
      return false;
    }
    this.view = 'parking';
    const held = await holdTerminal(this.options.terminalId);
    // Everything the server sent is here by the time it answers; this waits for xterm to have it too.
    await new Promise<void>((resolve) => this.write(terminal, '', resolve));
    if (this.disposed) {
      return false;
    }
    if (!held.ok || !held.value.ok) {
      this.view = 'here';
      this.parkLater();
      return false;
    }
    if ((this.shown && !evenIfShown) || !maySleep(terminal)) {
      await this.takeBack(terminal);
      return false;
    }
    const above = linesAboveCursor(terminal);
    this.letGo();
    if (above !== undefined) {
      const answer = await keepTerminal(this.options.terminalId, above);
      if (!answer.ok || !answer.value.ok) {
        console.warn('[terminal] the server did not keep where a hidden terminal was scrolled to');
      }
    }
    // Only now may the tab ask for it back: asked sooner, the server would not have the place yet.
    this.view = 'parked';
    if (this.wanted() && !this.disposed) {
      await this.wake();
    }
    return true;
  }

  // Parking that stops before the terminal was let go: what it was not sent meanwhile is written after all.
  private async takeBack(terminal: Terminal): Promise<void> {
    this.view = 'waking';
    const answer = await showTerminal(this.options.terminalId, this.at);
    if (this.disposed) {
      return;
    }
    if (answer.ok && answer.value.ok && answer.value.screen !== undefined) {
      // Too far behind to be caught up: built anew from the screen the server sent.
      this.letGo();
      const rebuilt = this.create(answer.value.screen);
      this.restore(rebuilt, answer.value);
      this.arrived(rebuilt);
      this.initialize();
      return;
    }
    if (answer.ok && answer.value.ok) {
      this.write(terminal, answer.value.after);
      this.at = answer.value.at;
    }
    this.arrived(terminal);
  }

  private async wake(): Promise<void> {
    if (this.view !== 'parked') {
      return;
    }
    this.view = 'waking';
    const answer = this.fresh ? undefined : await showTerminal(this.options.terminalId);
    this.fresh = false;
    if (this.disposed) {
      return;
    }
    const shown = answer?.ok === true && answer.value.ok ? answer.value : undefined;
    const terminal = this.create(shown?.screen);
    this.restore(terminal, shown);
    this.arrived(terminal);
    this.initialize();
  }

  private restore(terminal: Terminal, shown: TerminalShown | undefined): void {
    const screen = shown?.screen;
    if (screen !== undefined) {
      // Before the callbacks are installed, so nothing in the old text is answered or announced a second time.
      this.write(terminal, screen.text, () => {
        if (screen.viewportLine !== undefined) {
          terminal.scrollToLine(screen.viewportLine);
        }
      });
    }
    this.installTerminalCallbacks(terminal);
    if (shown === undefined || screen === undefined) {
      this.process = { kind: 'idle' };
      this.at = 0;
      return;
    }
    this.process = { kind: 'ready', size: { cols: screen.cols, rows: screen.rows } };
    this.at = shown.at;
    this.write(terminal, shown.after);
    if (shown.title !== undefined) {
      this.options.titleChanged(shown.title);
    }
  }

  private arrived(terminal: Terminal): void {
    this.view = 'here';
    for (const chunk of this.queued.splice(0)) {
      this.write(terminal, unseenText(chunk, this.at));
      this.at = Math.max(this.at, chunk.at);
    }
    this.parkLater();
  }

  private letGo(): void {
    this.history?.close();
    this.terminal?.dispose();
    this.terminal = undefined;
    this.fitAddon = undefined;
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
    this.history?.close();
    this.terminal?.scrollToBottom();
  }

  // Puts the terminal on screen: fetched from the server first, or one built again out of sight.
  private initialize(): void {
    const host = this.options.host;
    if (this.terminal?.element || this.disposed || host.offsetWidth === 0 || host.offsetHeight === 0) {
      return;
    }
    if (this.view === 'parked' && this.wanted()) {
      void this.wake();
    } else if (this.view === 'here' && this.terminal !== undefined) {
      this.open(this.terminal, host);
    }
  }

  // Made at the size its text was written at; the fit that follows wraps the lines anew, as any resize does.
  private create(size: { readonly cols: number; readonly rows: number } | undefined): Terminal {
    const terminal = new Terminal({
      ...LOOK,
      cursorBlink: true,
      scrollback: TERMINAL_VIEW_LINES,
      ...(size === undefined ? {} : { cols: size.cols, rows: size.rows }),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    this.terminal = terminal;
    this.fitAddon = fitAddon;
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

  // Output for the terminal as it is now: written, or kept for after the screen that is on its way.
  private receive(chunk: { readonly data: string; readonly at: number }): void {
    const written = (): void => acknowledgeTerminalData(this.options.terminalId, chunk.data.length);
    if (this.view === 'waking') {
      this.queued.push(chunk);
      written();
    } else if (this.terminal === undefined) {
      // The server has it, and the screen asked for later will too; the shell must not wait for a view.
      written();
    } else {
      this.write(this.terminal, unseenText(chunk, this.at), written);
      this.at = Math.max(this.at, chunk.at);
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

  private installBridgeListeners(): void {
    const removeData = onTerminalData((event) => {
      if (event.id === this.options.terminalId && !this.disposed) {
        this.receive(event);
      }
    });
    const removeTitle = onTerminalTitle(({ id, title }) => {
      if (id === this.options.terminalId && !this.disposed) {
        this.options.titleChanged(title);
      }
    });
    this.removeBridgeListeners = () => {
      removeData();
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
