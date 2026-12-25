// A terminal's buffer as text, for a tab nobody sees (terminalRuntime.ts says why). Pure but for the terminal it is given.
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { Terminal } from '@xterm/xterm';
import { assert } from '../../../shared/core/assert';

/** Everything a terminal held: written into a new one of the same size, it shows and behaves as the old one did. */
export interface SleepingTerminal {
  readonly text: string;
  readonly cols: number;
  readonly rows: number;
  /** The first line on screen of a tab left scrolled up, so it comes back there; undefined for one following its output. */
  readonly viewportLine: number | undefined;
}

/**
 * Whether the terminal can be put away now. Not while a full-screen program has it (an editor, a pager): its screen is
 * the program's to redraw, and what it asked of the terminal beyond the modes text can restore is not known here.
 */
export function maySleep(terminal: Terminal): boolean {
  return terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none';
}

export function keptText(terminal: Terminal, serializer: SerializeAddon): SleepingTerminal {
  assert(maySleep(terminal), 'keptText: a full-screen program keeps its terminal');
  const text = serializer.serialize({ excludeAltBuffer: true });
  const buffer = terminal.buffer.active;
  assert(buffer.viewportY <= buffer.baseY, 'keptText: the view is within the buffer');
  return { text, cols: terminal.cols, rows: terminal.rows, viewportLine: buffer.viewportY === buffer.baseY ? undefined : buffer.viewportY };
}
