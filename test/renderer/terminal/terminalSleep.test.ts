// Goal: a terminal view written out as text comes back whole. All 10,000 lines of a full scrollback return with their
// characters, colors, weights and wrapping, and so do the cursor, the modes a shell set and the place it was scrolled
// to. A terminal a full-screen program has, or one that reports the mouse, is not let go.
// Method: the real xterm, which parses in Node without a page, filled past its limit with colored, wide and wrapped text;
// its serialized text, which is what the server writes a screen out as, is written into a new terminal of the same size
// and the two buffers are compared cell by cell. The place is what `linesAboveCursor` says
// (src/features/terminal/terminalSleep.ts, bundled through the renderer's bundler).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { SerializeAddon as SerializeAddonType } from '@xterm/addon-serialize';
import type { IBufferCell, Terminal as TerminalType } from '@xterm/xterm';
import { test } from 'vite-plus/test';
import type * as SleepModule from '../../../src/features/terminal/terminalSleep.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

const LINES_MAX = 10_000;
const COLS = 100;
const ROWS = 24;

const require = createRequire(import.meta.url);
const has =
  <T>(name: string) =>
  (value: unknown): value is T =>
    typeof value === 'object' && value !== null && name in value;
const xterm: unknown = require('@xterm/xterm');
const addon: unknown = require('@xterm/addon-serialize');
const sleep = loadRenderer('src/features/terminal/terminalSleep.ts');
assert.ok(has<{ readonly Terminal: typeof TerminalType }>('Terminal')(xterm));
assert.ok(has<{ readonly SerializeAddon: typeof SerializeAddonType }>('SerializeAddon')(addon));
assert.ok(has<typeof SleepModule>('maySleep')(sleep));
const { Terminal } = xterm;
const { SerializeAddon } = addon;
const { linesAboveCursor, maySleep } = sleep;

function opened(size: { readonly cols: number; readonly rows: number }): { readonly terminal: TerminalType; readonly serializer: SerializeAddonType } {
  const terminal = new Terminal({ scrollback: LINES_MAX, allowProposedApi: true, ...size });
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);
  return { terminal, serializer };
}

const written = (terminal: TerminalType, text: string): Promise<void> => new Promise((resolve) => terminal.write(text, resolve));

/** A cell as it is drawn: the same color named through either of the two palettes that share it is one color. */
function drawn(cell: IBufferCell | undefined): string {
  if (cell === undefined) {
    return '';
  }
  const characters = cell.getChars() || ' ';
  const ink = cell.isFgDefault() ? '' : `${cell.isFgRGB() ? 'rgb' : ''}${cell.getFgColor()}`;
  const paper = cell.isBgDefault() ? '' : `${cell.isBgRGB() ? 'rgb' : ''}${cell.getBgColor()}`;
  const marks = [cell.isBold(), cell.isItalic(), cell.isUnderline(), cell.isInverse(), cell.isDim(), cell.isStrikethrough()].map((mark) =>
    mark === 0 ? 0 : 1,
  );
  return characters === ' ' && paper === '' && marks.every((mark) => mark === 0) ? ' ' : `${characters}[${ink}|${paper}|${marks.join('')}]`;
}

function rowsOf(terminal: TerminalType): readonly string[] {
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_row, index) => {
    const line = buffer.getLine(index);
    const cells = Array.from({ length: terminal.cols }, (_cell, column) => drawn(line?.getCell(column)));
    return `${line?.isWrapped === true ? 'wrapped ' : ''}${cells.join('')}`.trimEnd();
  });
}

test('ten thousand lines come back as they were, with the cursor, the modes and the place', async () => {
  const { terminal, serializer } = opened({ cols: COLS, rows: ROWS });
  const lines = Array.from(
    { length: LINES_MAX + 500 },
    (_line, index) =>
      `\x1b[3${index % 8}m[${index}]\x1b[0m \x1b[1mbuilt\x1b[0m ${'x'.repeat(index % (COLS + 40))} \x1b[48;5;${index % 256};4mé漢字\x1b[0m \x1b[38;2;${index % 256};9;9mok\x1b[0m`,
  );
  await written(terminal, `${lines.join('\r\n')}\r\n\x1b[?2004h\x1b[?1h$ half typed`);
  terminal.scrollToLine(1_234);
  assert.ok(maySleep(terminal));
  const above = linesAboveCursor(terminal);
  assert.equal(above, terminal.buffer.active.baseY + terminal.buffer.active.cursorY - 1_234, 'a terminal scrolled up says where');

  const { terminal: woken } = opened({ cols: COLS, rows: ROWS });
  await written(woken, serializer.serialize());
  woken.scrollToLine(woken.buffer.active.baseY + woken.buffer.active.cursorY - (above ?? 0));

  const before = rowsOf(terminal);
  const after = rowsOf(woken);
  assert.equal(before.length, LINES_MAX + ROWS, 'the scrollback was full');
  assert.equal(after.length, before.length);
  assert.deepEqual(
    after.filter((row, index) => row !== before[index]),
    [],
  );
  assert.deepEqual(woken.modes, terminal.modes);
  assert.equal(woken.buffer.active.cursorX, terminal.buffer.active.cursorX);
  assert.equal(woken.buffer.active.cursorY, terminal.buffer.active.cursorY);
  assert.equal(woken.buffer.active.viewportY, 1_234);
});

test('a terminal a program draws on, or reads the mouse of, stays awake', async () => {
  const { terminal } = opened({ cols: COLS, rows: ROWS });
  await written(terminal, '$ less notes\r\n\x1b[?1049h full screen');
  assert.equal(maySleep(terminal), false);
  await written(terminal, '\x1b[?1049l');
  assert.equal(maySleep(terminal), true, 'left again');
  await written(terminal, '\x1b[?1000h');
  assert.equal(maySleep(terminal), false, 'the mouse is reported');
});
