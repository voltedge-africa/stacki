// Goal: a hidden terminal held by the server comes back with every line it had and every line printed meanwhile, where
// it was scrolled to, and answers the program in it while nobody looks.
// Method: the module over the real headless xterm, with text taken from a second one as a page's serializer takes it.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Terminal as TerminalType } from '@xterm/headless';
import { test } from 'vite-plus/test';
import { HELD_SCROLLBACK_LINES, HeldTerminals } from '#dist/electron/terminal/heldTerminals.js';

const headless: unknown = createRequire(import.meta.url)('@xterm/headless');
const has = (value: unknown): value is { readonly Terminal: typeof TerminalType } => typeof value === 'object' && value !== null && 'Terminal' in value;
assert.ok(has(headless));
const { Terminal } = headless;

const written = (terminal: TerminalType, text: string): Promise<void> => new Promise((resolve) => terminal.write(text, resolve));
const SIZE = { cols: 40, rows: 10 };
const numbered = (from: number, count: number): string => Array.from({ length: count }, (_, index) => `line ${from + index}\r\n`).join('');

/** The text's lines as a terminal of the same size shows them, scrollback included. */
async function linesOf(text: string): Promise<readonly string[]> {
  const terminal = new Terminal({ ...SIZE, scrollback: HELD_SCROLLBACK_LINES, allowProposedApi: true });
  await written(terminal, text);
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString(true) ?? '');
}

const silent = { answer: () => undefined, titled: () => undefined };

test('a held terminal returns its lines and those printed while it was hidden, at the line it was scrolled to', async () => {
  const held = new HeldTerminals();
  let takenCount = 0;
  const taken = (): void => {
    takenCount += 1;
  };
  assert.equal(held.output('a', 'seen', taken), false, 'a shown terminal prints to the page');
  held.hold('a');
  assert.equal(held.output('a', numbered(500, 1), taken), true);
  assert.equal(await held.keep('a', { ...SIZE, text: numbered(0, 500), viewportLine: 100 }, silent), true);
  held.output('a', numbered(501, 2_000), taken);
  const shown = await held.show('a');
  assert.ok(shown?.screen);
  const lines = await linesOf(shown.screen.text + shown.after);
  assert.deepEqual(
    lines.filter((line) => line !== ''),
    Array.from({ length: 2_501 }, (_, index) => `line ${index}`),
  );
  assert.equal(lines[shown.screen.viewportLine ?? -1], 'line 100');
  assert.equal(takenCount, 2, 'held output counts as read');
  assert.equal(held.count(), 0);
  assert.equal(held.output('a', 'seen again', taken), false);
});

test('the view follows the same line as old lines leave a full scrollback, and a terminal at its end stays there', async () => {
  const held = new HeldTerminals();
  held.hold('scrolled');
  held.hold('following');
  await held.keep('scrolled', { ...SIZE, text: numbered(0, 9_000), viewportLine: 4_000 }, silent);
  await held.keep('following', { ...SIZE, text: numbered(0, 50) }, silent);
  held.output('scrolled', numbered(9_000, 3_000), () => undefined);
  const scrolled = await held.show('scrolled');
  assert.ok(scrolled?.screen);
  const lines = await linesOf(scrolled.screen.text);
  assert.equal(lines.at(-2), 'line 11999');
  assert.equal(lines[scrolled.screen.viewportLine ?? -1], 'line 4000');
  assert.equal((await held.show('following'))?.screen?.viewportLine, undefined);
});

test('a hidden terminal answers its program and reports its title, but not for what was already on it', async () => {
  const held = new HeldTerminals();
  const answers: string[] = [];
  const titles: string[] = [];
  held.hold('a');
  await held.keep('a', { ...SIZE, text: 'asked before\x1b[6n\x1b]0;old\x07' }, { answer: (data) => answers.push(data), titled: (title) => titles.push(title) });
  await new Promise<void>((resolve) => held.output('a', '\r\nnow\x1b[6n\x1b]0;new\x07', resolve));
  assert.deepEqual(answers, ['\x1b[2;4R']);
  assert.deepEqual(titles, ['new']);
  held.drop('a');
  assert.equal(held.count(), 0);
});

test('shown again before its text arrived, a terminal gets back only what was collected', async () => {
  const held = new HeldTerminals();
  held.hold('a');
  held.output('a', 'one ', () => undefined);
  held.output('a', 'two', () => undefined);
  assert.deepEqual(await held.show('a'), { screen: undefined, after: 'one two' });
  assert.equal(await held.keep('a', { ...SIZE, text: 'late' }, silent), false);
  assert.equal(await held.show('a'), undefined);
});
