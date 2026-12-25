// Goal: every line of a terminal's older output can be reached window by window: walking back and then forward meets
// every line in order, each window begins where a line does, and a line longer than a window is shown in pages.
// Method: the paging module (bundled through the renderer's bundler) over a string read in small pages, as the server
// gives them.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as HistoryModule from '../../../src/features/terminal/terminalHistory.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

const history: unknown = loadRenderer('src/features/terminal/terminalHistory.ts');
const has = (value: unknown): value is typeof HistoryModule => typeof value === 'object' && value !== null && 'windowBefore' in value;
assert.ok(has(history));
const { windowAfter, windowBefore } = history;

const reader = (output: string) => (from: number) => Promise.resolve(output.slice(from, from + 997));
const size = { lines: 300, chars: 20_000 };

test('walking back and then forward meets every line', async () => {
  const output = Array.from({ length: 20_000 }, (_, index) => `line ${index}\r\n`).join('');
  const read = reader(output);
  let window = await windowBefore(read, output.length, size);
  assert.equal(window.text.split('\n').length - 1, 300);
  let gathered = window.text;
  while (window.from > 0) {
    assert.equal(output[window.from - 1], '\n', 'a window begins with a line');
    window = await windowBefore(read, window.from, size);
    gathered = window.text + gathered;
  }
  assert.ok(gathered === output);
  let forward = '';
  for (let from = 0; from < output.length;) {
    const next = await windowAfter(read, from, { ...size, limit: output.length });
    assert.ok(next.to > from);
    forward += next.text;
    from = next.to;
  }
  assert.ok(forward === output);
});

test('a line longer than a window comes in pages, and nothing past the limit is read', async () => {
  const output = `before\r\n${'y'.repeat(70_000)}\r\nafter\r\n`;
  const read = reader(output);
  let stop = output.length;
  let gathered = '';
  while (stop > 0) {
    const window = await windowBefore(read, stop, size);
    assert.ok(window.from < stop && window.text.length <= size.chars);
    gathered = window.text + gathered;
    stop = window.from;
  }
  assert.ok(gathered === output);
  const limited = await windowAfter(read, 0, { ...size, limit: 5 });
  assert.equal(limited.text, 'befor');
});
