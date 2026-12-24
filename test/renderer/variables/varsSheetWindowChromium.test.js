// Goal: a long variables sheet, drawn a window at a time, keeps real layout: scrolled through from top to bottom no
// space left by an undrawn row ever shows, each name stays level with its values, the heights the window is worked out
// from are the heights the stylesheet gives, the value columns stay scrolled sideways together, a value half typed
// survives scrolling away and back, and a row dragged in a partly drawn sheet lands where the line showed.
// Method: jsdom has no layout, so the real sheet over eight generated groups (titled, untitled and matrix ones, far more
// than 150 lines) is bundled for the browser with the app's own stylesheets and mounted in one hidden Electron window
// (mock keychain, throwaway user data). Scrolls, typing and the drag are the browser's own; boxes are read once two
// reads agree, never after a fixed pause.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildSync } = require('esbuild');
const { ROOT, repoPath } = require('../../helpers/sources.js');
const { runElectronProbe } = require('../../helpers/electronProbe.js');

const SHEETS = ['src/features/style/tokens.css', 'src/app/styles.css', 'src/ui/controls.css', 'src/ui/popup.css'];
// The groups drawn: [title, kind, rows]. An undefined title is a group no comment names.
const GROUPS = [
  [undefined, 'rows', 40],
  ['Spacing', 'rows', 70],
  ['Heading', 'matrix', 25],
  [undefined, 'matrix', 25],
  ['Colors', 'rows', 60],
  ['Radius', 'rows', 3],
  ['Text', 'matrix', 30],
  ['Motion', 'rows', 80],
];
// The sheet's slots in order (variableRows.ts buildSheetSlots): each group's heading when it has one, its rows, its end.
const SLOTS = GROUPS.flatMap(([title, , rows], group) => [
  ...(title === undefined ? [] : [`heading:${group}`]),
  ...Array.from({ length: rows }, (_, index) => `v-${group}-${index}`),
  `end:${group}`,
]);
const ROWS = GROUPS.reduce((sum, [, , rows]) => sum + rows, 0);
// What the whole sheet is tall by the heights the window assumes (VariableTable.tsx): rows and titles 30, a matrix's
// column heads 34, each group's last line with the space under it 52.
const MODEL_PX = GROUPS.reduce((sum, [title, kind, rows]) => sum + rows * 30 + (title === undefined ? 0 : 30) + (kind === 'matrix' ? 34 : 0) + 52, 0);

const ENTRY = `
import { createRoot } from 'react-dom/client';
import Sheet from ${JSON.stringify(repoPath('src/features/variables/VariableTable.tsx'))};

const groups = ${JSON.stringify(GROUPS.map(([title, kind, rows]) => [title ?? '', kind, rows]))};
const column = (id) => ({ id, label: id, selector: id });
const modes = [column('light'), column('dark'), column('contrast')];
const families = [column('h1'), column('h2'), column('h3'), column('h4')];
const blocks = groups.map(([title, kind, count], group) => {
  const columns = kind === 'matrix' ? families : modes;
  return {
    kind,
    ...(kind === 'matrix' ? { columns } : {}),
    title: title === '' ? undefined : title,
    rows: Array.from({ length: count }, (_, index) => {
      const label = 'v-' + group + '-' + index;
      return {
        name: '--' + label,
        label,
        cells: columns.map((each) => ({ file: 'tokens.css', selector: ':root', name: '--' + each.id + '-' + label, value: index + 'px', valueStart: index, kind: 'length' })),
      };
    }),
  };
});
window.moves = [];
createRoot(document.getElementById('root')).render(
  <div className="cms-view vars-view" style={{ width: 760, height: 520, display: 'flex', flexDirection: 'column' }}>
    <Sheet blocks={blocks} group={{ kind: 'modes', label: 'Theme', columns: modes, blocks }} onSave={() => undefined}
      onMove={(slots, from, to) => { window.moves.push([from, to]); }} />
  </div>,
);
`;

// Runs in the page: what the view shows now.
const PAGE = String.raw`
window.sheet = {
  body() { return document.querySelector('.vars-body'); },
  names() {
    return [...document.querySelectorAll('.vars-table:not(.vars-sheet-head) .vars-fixed > .vars-row:not(.is-head):not(.vars-section):not(.vars-add)')];
  },
  rowNamed(name) { return this.names().find((row) => row.querySelector('.vars-name-text').textContent === name); },
  view() {
    const body = this.body().getBoundingClientRect();
    const head = document.querySelector('.vars-sheet-head').getBoundingClientRect();
    return { top: head.bottom, bottom: body.top + this.body().clientHeight, left: body.left, right: body.right };
  },
  read() {
    const view = this.view();
    const inView = (rect) => rect.height > 0 && rect.bottom > view.top + 1 && rect.top < view.bottom - 1;
    // Undrawn rows stand as spaces in both halves; none may be in view.
    const spaces = [...document.querySelectorAll('.vars-fixed > div[aria-hidden="true"]:not([class]), .vars-space')]
      .map((space) => space.getBoundingClientRect())
      .filter(inView)
      .map((rect) => [Math.round(rect.top), Math.round(rect.height)]);
    const apart = [];
    const heights = new Set();
    const lefts = new Set();
    let drawn = 0;
    for (const table of document.querySelectorAll('.vars-table:not(.vars-sheet-head)')) {
      const names = [...table.querySelectorAll('.vars-fixed > .vars-row:not(.is-head):not(.vars-section):not(.vars-add)')];
      const strip = table.querySelector('.vars-scroll-rows');
      const values = [...strip.querySelectorAll(':scope > .vars-row:not(.vars-space)')];
      drawn += names.length;
      if (names.length !== values.length) apart.push(['count', names.length, values.length]);
      names.forEach((row, index) => {
        const name = row.getBoundingClientRect();
        const value = values[index] && values[index].getBoundingClientRect();
        heights.add(name.height);
        if (value) heights.add(value.height);
        if (value && Math.abs(name.top - value.top) > 0.5) apart.push([row.textContent, name.top, value.top]);
      });
      // A matrix's own column count gives it its own sideways position (variableScroll.ts lanes).
      if (strip.dataset.scrollLane === '3') lefts.add(Math.round(strip.scrollLeft));
    }
    const start = document.querySelector('.vars-sheet-head').nextElementSibling;
    const last = [...document.querySelectorAll('.vars-table:not(.vars-sheet-head)')].at(-1);
    const contentPx = last.getBoundingClientRect().bottom + parseFloat(getComputedStyle(last).marginBottom) - start.getBoundingClientRect().top;
    return { spaces, apart, heights: [...heights], lefts: [...lefts], drawn, contentPx, scrollTop: this.body().scrollTop, max: this.body().scrollHeight - this.body().clientHeight };
  },
  centre(element) {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + 6), y: Math.round(rect.top + rect.height / 2), top: rect.top, height: rect.height };
  },
};
`;

const PROBE = `const { app, BrowserWindow } = require('electron');
const path = require('path');
app.disableHardwareAcceleration();
app.on('window-all-closed', () => app.quit());
const { pollUntil, waitForSteady } = require(${JSON.stringify(repoPath('test/helpers/waitFor.js'))});
process.on('unhandledRejection', (error) => {
  console.error('probe failed: ' + String((error && error.stack) || error));
  app.exit(1);
});
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 820, height: 580, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const js = (code) => win.webContents.executeJavaScript(code);
  await win.loadURL('file://' + path.join(__dirname, 'index.html'));
  const until = (what, expression) => pollUntil({ what, read: () => js(expression), until: Boolean });
  const settled = async (what) => {
    await waitForSteady({ what, read: () => js('JSON.stringify(sheet.read())'), until: () => true });
    return JSON.parse(await js('JSON.stringify(sheet.read())'));
  };
  await until('the sheet', 'window.sheet !== undefined && sheet.body() !== null && sheet.names().length > 0');
  const out = { steps: [] };
  // The value columns are scrolled sideways before the sheet is scrolled down: rows drawn later must follow.
  await js("(() => { const bar = document.querySelector('.vars-horizontal-scroll'); bar.scrollLeft = 40; bar.dispatchEvent(new Event('scroll')); })()");
  out.first = await settled('the top');
  const stepPx = 230;
  for (let top = 0; top <= out.first.max + stepPx; top += stepPx) {
    await js('sheet.body().scrollTop = ' + top);
    out.steps.push(await settled('at ' + top));
  }
  // Type into a value, scroll to the end and back, with the browser's own typing.
  await js('sheet.body().scrollTop = 0');
  await settled('back at the top');
  // A press of the mouse on the value, as a person edits it: a window never shown hears no focus event from script.
  const field = await js("(() => { const input = document.querySelectorAll('.vars-scroll-rows input.var-input')[2]; window.typed = input; const cell = input.closest('.var-cell').getBoundingClientRect(); return { x: Math.round(cell.left + 20), y: Math.round(cell.top + cell.height / 2) }; })()");
  for (const type of ['mouseDown', 'mouseUp']) {
    win.webContents.sendInputEvent({ type, x: field.x, y: field.y, button: 'left', clickCount: 1 });
  }
  await until('the field taken', "window.typed.closest('.var-cell').contains(document.activeElement)");
  await js('window.typed.select()');
  await win.webContents.insertText('99rem');
  await until('the typed value', "window.typed.closest('.var-cell').textContent.includes('99rem') || window.typed.value === '99rem'");
  await js('sheet.body().scrollTop = sheet.body().scrollHeight');
  out.away = await settled('away from the typed row');
  out.kept = await js('({ connected: window.typed.isConnected, value: window.typed.value })');
  await js('sheet.body().scrollTop = 0');
  await settled('back to the typed row');
  out.returned = await js("({ same: document.querySelectorAll('.vars-scroll-rows input.var-input')[2] === window.typed, value: window.typed.value })");
  await js('window.typed.blur()');
  // Drag a row down three rows in the middle of the sheet: onto the upper half of the row four below.
  await js('sheet.body().scrollTop = 3400');
  await settled('the middle');
  const picked = await js("(() => { const view = sheet.view(); const rows = sheet.names().filter((row) => { const r = row.getBoundingClientRect(); return r.top > view.top + 40 && r.bottom < view.bottom - 40; }); const from = rows[0]; const to = rows[4]; return { from: from.querySelector('.vars-name-text').textContent, to: to.querySelector('.vars-name-text').textContent, down: sheet.centre(from.querySelector('.vars-grip')), over: sheet.centre(to.querySelector('.vars-grip')) }; })()");
  const x = picked.down.x;
  const y = Math.round(picked.over.top + picked.over.height * 0.25);
  const mouse = (type, at) => win.webContents.sendInputEvent({ type, x, y: at, button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
  mouse('mouseDown', picked.down.y);
  mouse('mouseMove', picked.down.y + 12);
  await until('the drag under way', "document.querySelector('.vars-row.is-dragging') !== null");
  mouse('mouseMove', y);
  const lineShown = "document.querySelector('.vars-fixed .drop-before .vars-name-text')?.textContent ?? ''";
  await waitForSteady({ what: 'the line', read: () => js(lineShown), until: (name) => name !== '' });
  out.line = await js(lineShown);
  mouse('mouseUp', y);
  await until('the move', 'window.moves.length === 1');
  out.picked = picked;
  out.move = await js('window.moves[0]');
  console.log(JSON.stringify(out));
  app.quit();
});`;

const failures = [];
let checked = 0;
const check = (what, condition, detail) => {
  checked++;
  if (!condition) {
    failures.push(`  ${what}${detail ? `\n    ${detail}` : ''}`);
  }
};

(() => {
  const electronPath = (() => {
    try {
      return require('electron');
    } catch {
      return undefined;
    }
  })();
  if (typeof electronPath !== 'string') {
    console.log('vars-sheet-window-chromium: skipped  [needs a Chromium]');
    return;
  }
  const directory = repoPath('node_modules/.stacki-test/vars-sheet-window-chromium');
  fs.mkdirSync(directory, { recursive: true });
  const entry = path.join(directory, 'entry.tsx');
  fs.writeFileSync(entry, ENTRY);
  buildSync({
    entryPoints: [entry],
    outfile: path.join(directory, 'entry.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    // The sheet's own sheets (the value editors' among them) are bundled beside the script, as the app bundles them.
    loader: { '.svg': 'text', '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.png': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [path.join(ROOT, 'node_modules')],
    logLevel: 'silent',
  });
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    `<!doctype html><meta charset=utf-8>${SHEETS.map((file) => `<link rel="stylesheet" href="file://${path.join(ROOT, file)}">`).join('')}<link rel="stylesheet" href="entry.css"><style>body{margin:0;background:#191919;color:#f5f5f5;font:12px system-ui}*,*::before,*::after{transition:none!important;animation:none!important}#root{margin:20px}</style><div id="root"></div><script>${PAGE}</script><script defer src="entry.js"></script>`,
  );
  fs.writeFileSync(path.join(directory, 'probe.js'), PROBE);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-vars-sheet-'));
  // The variable must be absent, not empty: an empty value still makes Electron run as plain Node on Windows.
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const run = runElectronProbe(electronPath, [path.join(directory, 'probe.js'), '--use-mock-keychain', `--user-data-dir=${userData}`], { env: environment });
  fs.rmSync(userData, { recursive: true, force: true });
  const line = (run.stdout || '').split('\n').find((text) => text.trim().startsWith('{'));
  if (!line) {
    check('the browser probe ran', false, (run.stderr || run.stdout || '').slice(0, 1600));
  } else {
    const out = JSON.parse(line);
    const reads = [out.first, ...out.steps, out.away];
    const worst = (pick) =>
      JSON.stringify(
        reads
          .map((read) => [read.scrollTop, pick(read)])
          .filter(([, found]) => found.length > 0)
          .slice(0, 4),
      );
    check(
      'no undrawn row ever shows in view',
      reads.every((read) => read.spaces.length === 0),
      worst((read) => read.spaces),
    );
    check(
      'every name is level with its values',
      reads.every((read) => read.apart.length === 0),
      worst((read) => read.apart),
    );
    check(
      'every drawn row is 30px',
      reads.every((read) => read.heights.every((height) => height === 30)),
      worst((read) => read.heights.filter((height) => height !== 30)),
    );
    check(
      "the sheet is as tall as the window's heights add up to (rows and titles 30, column heads 34, group ends 52)",
      reads.every((read) => Math.abs(read.contentPx - MODEL_PX) <= 1),
      JSON.stringify([MODEL_PX, [...new Set(reads.map((read) => read.contentPx))]]),
    );
    check(
      'the columns stay scrolled sideways together',
      reads.every((read) => read.lefts.length === 1 && read.lefts[0] === 40),
      worst((read) => (read.lefts.join() === '40' ? [] : read.lefts)),
    );
    check(
      'only a window of the rows is drawn',
      reads.every((read) => read.drawn < ROWS / 2),
      String(Math.max(...reads.map((read) => read.drawn))),
    );
    check('the sheet was scrolled to its end', out.steps.at(-1).scrollTop === out.first.max, JSON.stringify([out.steps.at(-1).scrollTop, out.first.max]));
    check('a half-typed value survives scrolling away', out.kept.connected && out.kept.value === '99rem', JSON.stringify(out.kept));
    check('and is in the very same field on return', out.returned.same && out.returned.value === '99rem', JSON.stringify(out.returned));
    check('the line shows before the row under the pointer', out.line === out.picked.to, JSON.stringify([out.line, out.picked.to]));
    const expected = [SLOTS.indexOf(out.picked.from), SLOTS.indexOf(out.picked.to)];
    check('the drag lands where the line showed', JSON.stringify(out.move) === JSON.stringify(expected), JSON.stringify([out.move, expected, out.picked]));
  }
  if (failures.length > 0) {
    console.error(`vars-sheet-window-chromium: ${failures.length} of ${checked} checks failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`vars-sheet-window-chromium: ${checked} checks passed`);
})();
