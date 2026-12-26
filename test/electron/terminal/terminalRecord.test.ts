// Goal: what the server keeps of a terminal loses nothing. All of its output can be read back from any place in it, a
// view built from the screen shows what one that never left would, at the line it was scrolled to, and a terminal with
// no view still answers its program.
// Method: the module over the real headless xterm; a second headless terminal stands for the page's view.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Terminal as TerminalType } from '@xterm/headless';
import { test } from 'vite-plus/test';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { OUTPUT_MEMORY_CHARS, scrollbackFile, sweepScrollback } from '#dist/electron/terminal/outputLog.js';
import { loadScreens, TerminalRecord } from '#dist/electron/terminal/terminalRecord.js';
import { TERMINAL_VIEW_LINES, unseenText } from '#dist/shared/ipc/terminalView.js';

const headless: unknown = createRequire(import.meta.url)('@xterm/headless');
const has = (value: unknown): value is { readonly Terminal: typeof TerminalType } => typeof value === 'object' && value !== null && 'Terminal' in value;
assert.ok(has(headless));
const { Terminal } = headless;

const SIZE = { cols: 40, rows: 10 };
const FOLDER = longTemporaryFolder('webstudio-terminal-record-');
const PAGE_CHARS = 64 * 1024;
const numbered = (from: number, count: number): string => Array.from({ length: count }, (_, index) => `line ${from + index}\r\n`).join('');
const silent = { answer: () => undefined, titled: () => undefined };
const nothing = (): void => undefined;

async function record(voice: ConstructorParameters<typeof TerminalRecord>[2]['voice'] = silent): Promise<TerminalRecord> {
  return new TerminalRecord(await loadScreens(), SIZE, { voice, file: scrollbackFile(FOLDER) });
}

/** The text's lines as a view of the same size shows them, scrollback included. */
async function linesOf(text: string): Promise<readonly string[]> {
  const terminal = new Terminal({ ...SIZE, scrollback: TERMINAL_VIEW_LINES, allowProposedApi: true });
  await new Promise<void>((resolve) => terminal.write(text, resolve));
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString(true) ?? '');
}

test('every character printed is read back in pages, past what any view holds', async () => {
  const kept = await record();
  const printed = numbered(0, TERMINAL_VIEW_LINES * 3);
  for (let at = 0; at < printed.length; at += 4_099) {
    kept.output(printed.slice(at, at + 4_099), nothing);
  }
  const pages: string[] = [];
  let from = 0;
  for (let page = kept.read(from); from < page.end; page = kept.read(from)) {
    assert.ok(page.data.length <= PAGE_CHARS);
    pages.push(page.data);
    from = page.next;
  }
  assert.ok(pages.length > 1, 'read in more than one page');
  assert.equal(pages.join(''), printed);
  assert.equal(kept.read(100).data, printed.slice(100, 100 + PAGE_CHARS));
  kept.dispose();
});

test('output far past what stays in memory is all read back, from a file that goes with the terminal', async () => {
  const kept = await record();
  const before = fs.existsSync(FOLDER) ? fs.readdirSync(FOLDER) : [];
  // Characters of two and four bytes among them: the file must give back each as it was.
  const piece = (index: number): string => `${index} é漢🎉 ${'x'.repeat(5_000)}\r\n`;
  const pieces = Array.from({ length: (OUTPUT_MEMORY_CHARS * 3) / 5_000 }, (_, index) => piece(index));
  for (const data of pieces) {
    kept.output(data, nothing);
  }
  const printed = pieces.join('');
  const [file] = fs.readdirSync(FOLDER).filter((name) => !before.includes(name));
  assert.ok(file, 'older output went to a file');
  assert.ok(fs.statSync(path.join(FOLDER, file)).size >= (printed.length - OUTPUT_MEMORY_CHARS) * 2);
  const pages: string[] = [];
  let from = 0;
  for (let page = kept.read(from); from < page.end; page = kept.read(from)) {
    pages.push(page.data);
    from = page.next;
  }
  assert.ok(pages.join('') === printed, 'all of it, as printed');
  assert.ok((await kept.show(0))?.screen, 'a view too far behind is given the screen');
  kept.dispose();
  assert.equal(fs.existsSync(path.join(FOLDER, file)), false);
});

test('what a server that no longer runs left behind is removed, and what a running one holds is not', () => {
  const folder = longTemporaryFolder('webstudio-terminal-sweep-');
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(path.join(folder, `${ended}-1-1.utf16`), 'left');
  const held = path.basename(scrollbackFile(folder));
  fs.writeFileSync(path.join(folder, held), 'held');
  sweepScrollback(folder);
  assert.deepEqual(fs.readdirSync(folder), [held]);
});

test('a view let go comes back with its lines and those printed meanwhile, at the line it was scrolled to', async () => {
  const kept = await record();
  assert.equal(kept.output(numbered(0, 500), nothing), numbered(0, 500).length, 'a viewed terminal is sent what it prints');
  kept.hold();
  // The view showed line 100 first: that many lines above the cursor, which stands on the line after the last.
  assert.equal(await kept.keepPlace(500 - 100), true);
  let takenCount = 0;
  const sent = kept.output(numbered(500, 2_000), () => {
    takenCount += 1;
  });
  assert.equal(sent, undefined, 'nothing is sent to a view that is gone');
  const shown = await kept.show();
  assert.ok(shown?.screen);
  const lines = await linesOf(shown.screen.text + shown.after);
  assert.deepEqual(
    lines.filter((line) => line !== ''),
    Array.from({ length: 2_500 }, (_, index) => `line ${index}`),
  );
  assert.equal(lines[shown.screen.viewportLine ?? -1], 'line 100');
  assert.equal(takenCount, 1, 'what no view takes counts as read');
  assert.ok((kept.output('again', nothing) ?? 0) > shown.at, 'sent again, and further along');
  kept.dispose();
});

test('following from a number misses nothing and repeats nothing', async () => {
  const kept = await record();
  kept.output('one ', nothing);
  const read = kept.read(0);
  const at = kept.output('two ', nothing) ?? 0;
  const shown = await kept.show(read.next);
  assert.equal(`${read.data}${shown?.after ?? ''}`, 'one two ');
  assert.equal(shown?.screen, undefined);
  assert.equal(unseenText({ data: 'two ', at }, shown?.at ?? 0), '', 'an event already covered adds nothing');
  assert.equal(unseenText({ data: 'two ', at }, at - 2), 'o ', 'and one half covered, its other half');
  kept.dispose();
});

test('a terminal with no view answers its program, and says where its cursor is and whether a program has the screen', async () => {
  const answers: string[] = [];
  const titles: string[] = [];
  const kept = await record({ answer: (data) => answers.push(data), titled: (title) => titles.push(title) });
  kept.output('asked before\x1b[6n\x1b]0;old\x07', nothing);
  kept.hold();
  await new Promise<void>((resolve) => kept.output('\r\nnow\x1b[6n\x1b]0;new\x07', resolve));
  assert.deepEqual(answers, ['\x1b[2;4R']);
  assert.deepEqual(titles, ['new']);
  assert.deepEqual(await kept.state(), { cursor: { x: 3, y: 1 }, alternate: false, ...SIZE, at: kept.read(0).end });
  kept.output('\x1b[?1049h', nothing);
  assert.equal((await kept.state())?.alternate, true);
  assert.equal((await kept.show())?.title, 'new');
  const asked = kept.state();
  kept.dispose();
  assert.equal(await asked, undefined, 'a question outlived by its terminal is answered with nothing');
});
