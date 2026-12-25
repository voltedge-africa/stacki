// Whether a terminal's view may be let go, and where it stood (terminalRuntime.ts says why). Pure but for the terminal.
import type { Terminal } from '@xterm/xterm';
import { assert } from '../../../shared/core/assert';

/**
 * Whether the terminal can be put away now. Not while a full-screen program has it (an editor, a pager): its screen is
 * the program's to redraw, and what it asked of the terminal beyond the modes text can restore is not known here.
 */
export function maySleep(terminal: Terminal): boolean {
  return terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none';
}

/** How far above the cursor the first line on screen is, for a view scrolled up; undefined for one following its output. */
export function linesAboveCursor(terminal: Terminal): number | undefined {
  const buffer = terminal.buffer.active;
  assert(buffer.viewportY <= buffer.baseY, 'linesAboveCursor: the view is within the buffer');
  return buffer.viewportY === buffer.baseY ? undefined : buffer.baseY + buffer.cursorY - buffer.viewportY;
}
