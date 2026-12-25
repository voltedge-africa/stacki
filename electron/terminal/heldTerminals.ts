// The screens of terminals nobody sees (openspec client-weight 5.2). A hidden tab gives up its xterm, whose DOM and
// cells cost the page most of its memory, and hands over what it showed as text. The server, where the shell already
// is, keeps that text in a terminal with no screen (@xterm/headless), writes into it what the shell prints meanwhile,
// and gives the whole of it back when the tab is shown. It keeps the same lines the visible terminal would.
//
// Three steps, because output on its way to the page must not fall between them:
//   1. hold: what the shell prints from now is kept here, not sent. The reply follows everything sent before it.
//   2. keep: the page writes its terminal out, with all of that in it, and lets it go.
//   3. show: the text comes back, and output goes to the page again after the reply.
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { IMarker, Terminal } from '@xterm/headless';
import { assert } from '../../shared/core/assert';

/** How many lines above the screen a terminal keeps, seen or held: the page's own limit (terminalRuntime.ts). */
export const HELD_SCROLLBACK_LINES = 10_000;

export interface KeptScreen {
  readonly text: string;
  readonly cols: number;
  readonly rows: number;
  /** The first line on screen of a terminal scrolled up; undefined for one that follows its output. */
  readonly viewportLine?: number | undefined;
}

export interface ShownScreen {
  /** Undefined when the screen was never handed over: the page still has its own. */
  readonly screen: KeptScreen | undefined;
  /** What the shell printed since, when it is not in `screen`. */
  readonly after: string;
}

export interface HeldVoice {
  /** An answer the program in the terminal asked for (where the cursor is, what the terminal can do). */
  readonly answer: (data: string) => void;
  readonly titled: (title: string) => void;
}

/** A terminal with no screen, and how much it has yet to parse. */
class Screen {
  private unparsed = 0;
  public viewport: IMarker | undefined;

  public constructor(
    public readonly terminal: Terminal,
    public readonly serializer: SerializeAddon,
  ) {}

  public get parsed(): boolean {
    return this.unparsed === 0;
  }

  public write(data: string, written: () => void = () => undefined): void {
    this.unparsed += 1;
    this.terminal.write(data, () => {
      this.unparsed -= 1;
      written();
    });
  }
}

type Held =
  | { kind: 'collecting'; chunks: string[] }
  | { kind: 'kept'; readonly screen: Screen }
  | { kind: 'showing'; readonly screen: Screen; readonly chunks: string[] };

export class HeldTerminals {
  private readonly held = new Map<string, Held>();

  public hold(id: string): void {
    if (!this.held.has(id)) {
      this.held.set(id, { kind: 'collecting', chunks: [] });
    }
  }

  /** Takes a shell's output when its terminal is held; false when it goes to the page. `taken` runs once it is kept. */
  public output(id: string, data: string, taken: () => void): boolean {
    const held = this.held.get(id);
    if (held === undefined) {
      return false;
    }
    switch (held.kind) {
      case 'kept':
        held.screen.write(data, taken);
        return true;
      case 'collecting':
      case 'showing':
        held.chunks.push(data);
        taken();
        return true;
    }
  }

  public async keep(id: string, kept: KeptScreen, voice: HeldVoice): Promise<boolean> {
    if (this.held.get(id)?.kind !== 'collecting') {
      return false;
    }
    const [{ Terminal: HeadlessTerminal }, { SerializeAddon: Serializer }] = await Promise.all([import('@xterm/headless'), import('@xterm/addon-serialize')]);
    // Read again after the load: the tab may have been shown or closed, and more output collected.
    const collecting = this.held.get(id);
    if (collecting?.kind !== 'collecting') {
      return false;
    }
    const terminal = new HeadlessTerminal({ cols: kept.cols, rows: kept.rows, scrollback: HELD_SCROLLBACK_LINES, allowProposedApi: true });
    const serializer = new Serializer();
    terminal.loadAddon(serializer);
    const screen = new Screen(terminal, serializer);
    await new Promise<void>((resolve) => screen.write(kept.text, resolve));
    const now = this.held.get(id);
    if (now !== collecting) {
      terminal.dispose();
      return false;
    }
    const buffer = terminal.buffer.active;
    screen.viewport = kept.viewportLine === undefined ? undefined : terminal.registerMarker(kept.viewportLine - (buffer.baseY + buffer.cursorY));
    // Listening only now: nothing in the old text is answered or announced a second time.
    terminal.onData(voice.answer);
    terminal.onTitleChange(voice.titled);
    this.held.set(id, { kind: 'kept', screen });
    for (const chunk of collecting.chunks) {
      screen.write(chunk);
    }
    return true;
  }

  /** The held terminal as text, and no longer held; undefined when it was not held. */
  public async show(id: string): Promise<ShownScreen | undefined> {
    const held = this.held.get(id);
    if (held === undefined) {
      return undefined;
    }
    if (held.kind === 'collecting') {
      this.held.delete(id);
      return { screen: undefined, after: held.chunks.join('') };
    }
    assert(held.kind === 'kept', 'HeldTerminals.show: one tab asks for its screen once');
    const showing: Held = { kind: 'showing', screen: held.screen, chunks: [] };
    this.held.set(id, showing);
    const { screen } = showing;
    // Output arriving from now is collected beside the terminal, so what it has left to parse only shrinks.
    while (!screen.parsed) {
      await new Promise<void>((resolve) => screen.write('', resolve));
    }
    if (this.held.get(id) !== showing) {
      return undefined;
    }
    this.held.delete(id);
    const { terminal, serializer, viewport } = screen;
    const shown: ShownScreen = {
      screen: {
        text: serializer.serialize(),
        cols: terminal.cols,
        rows: terminal.rows,
        // A line that has left the scrollback leaves the view at its top.
        ...(viewport === undefined ? {} : { viewportLine: Math.max(0, viewport.line) }),
      },
      after: showing.chunks.join(''),
    };
    terminal.dispose();
    return shown;
  }

  public drop(id: string): void {
    const held = this.held.get(id);
    this.held.delete(id);
    if (held !== undefined && held.kind !== 'collecting') {
      held.screen.terminal.dispose();
    }
  }

  public clear(): void {
    for (const id of [...this.held.keys()]) {
      this.drop(id);
    }
  }

  /** How many terminals are held: what the memory a closed project leaves behind is counted by. */
  public count(): number {
    return this.held.size;
  }
}
