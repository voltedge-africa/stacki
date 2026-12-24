// Goal: the CMS table's window keeps real layout: with the header stuck to the top and the keyboard's row held while it
// is scrolled far away, every drawn row sits exactly where its place in the collection says, no blank band ever shows
// under the header, and the keyboard brings its row back into view clear of the header.
// Method: jsdom has no layout, so the real CmsTable over a stand-in source of 600 items is bundled for the browser with
// the app's own sheets and mounted in one hidden Electron window (mock keychain, throwaway user data). The page is
// scrolled and keys are sent; boxes are read once the rows drawn cover the view, never after a fixed pause.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildSync } = require('esbuild');
const { ROOT, repoPath } = require('../../helpers/sources.js');
const { runElectronProbe } = require('../../helpers/electronProbe.js');

const SHEETS = [
  'src/features/style/tokens.css',
  'src/app/styles.css',
  'src/ui/controls.css',
  'src/ui/popup.css',
  'src/ui/emptyState.css',
  'src/features/cms/table/cmsTable.css',
  'src/features/cms/table/view/viewBar.css',
];
const COUNT = 600;

const ENTRY = `
import { createRoot } from 'react-dom/client';
import { CmsTable } from ${JSON.stringify(repoPath('src/features/cms/table/CmsTable.tsx'))};

window.avb = { projectMetadata: async () => ({ ok: true, value: {} }), writeProjectMetadata: async () => ({ ok: true, value: {} }) };
const adapter = {
  projectPath: '/project',
  access: { kind: 'edit' },
  viewKey: 'local:items.json',
  rows: Array.from({ length: ${COUNT} }, (_, index) => ({ index, key: 'item-' + index, title: 'Item ' + index })),
  columns: [],
  titleColumn: undefined,
  cell: () => ({ edit: 'locked', text: '', pasteable: false, loading: false }),
  renderPreview: () => undefined,
  valueOf: () => ({ kind: 'empty' }),
  bulkColumns: [],
  onVisibleRows: undefined,
  onValuesWanted: undefined,
  readCount: undefined,
  addItem: undefined,
  openItem: () => undefined,
};
createRoot(document.getElementById('root')).render(
  <div className="cms-view" style={{ width: 700, height: 500, display: 'flex', flexDirection: 'column' }}>
    <CmsTable adapter={adapter} title="Items" lead={undefined} toggle={undefined} />
  </div>,
);
`;

// Runs in the page: what the view shows now.
const PAGE = String.raw`
window.table = {
  scroller() { return document.querySelector('.cms-table-scroller'); },
  read() {
    const scroller = this.scroller();
    const head = document.querySelector('.cms-table-head').getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const rows = [...scroller.querySelectorAll('.cms-table-row:not(.cms-table-head)')].map((row) => {
      const rect = row.getBoundingClientRect();
      return { index: Number(row.getAttribute('aria-rowindex')) - 2, top: rect.top, bottom: rect.bottom };
    });
    const viewBottom = box.top + scroller.clientHeight;
    // Down the first column, under the header: every point of the view belongs to a row, until the last row ends.
    const blank = [];
    const last = rows.at(-1);
    for (let y = head.bottom + 1; y < viewBottom - 1; y += 4) {
      const hit = document.elementFromPoint(box.left + 20, y);
      if (!hit || !hit.closest('.cms-table-row')) blank.push(Math.round(y - box.top));
    }
    const active = document.getElementById(scroller.getAttribute('aria-activedescendant'));
    const activeBox = active && active.getBoundingClientRect();
    return {
      scrollTop: scroller.scrollTop, boxTop: box.top, headTop: head.top, headBottom: head.bottom, viewBottom, rows, blank,
      last: last && last.index,
      active: activeBox && { index: Number(active.closest('[aria-rowindex]').getAttribute('aria-rowindex')) - 2, top: activeBox.top, bottom: activeBox.bottom },
    };
  },
  covered() {
    const seen = this.read();
    return seen.rows.length > 0 && seen.blank.length === 0;
  },
  key(name) {
    this.scroller().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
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
  const win = new BrowserWindow({ show: false, width: 760, height: 560, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const js = (code) => win.webContents.executeJavaScript(code);
  await win.loadURL('file://' + path.join(__dirname, 'index.html'));
  const until = (what, expression) => pollUntil({ what, read: () => js(expression), until: Boolean });
  // What is read once the rows cover the view and two reads in a row agree.
  const settled = async (what) => {
    await until(what, 'window.table !== undefined && table.scroller() !== null && table.covered()');
    await waitForSteady({ what, read: () => js('JSON.stringify(table.read())'), until: () => true });
    return JSON.parse(await js('JSON.stringify(table.read())'));
  };
  const scrollTo = async (top, what) => {
    await js('table.scroller().scrollTop = ' + top);
    return settled(what);
  };
  const out = {};
  out.rest = await settled('the table');
  out.rowPx = out.rest.rows[0].bottom - out.rest.rows[0].top;
  out.middle = await scrollTo(200 * out.rowPx + 7, 'the middle');
  out.end = await scrollTo(1000000, 'the end');
  out.back = await scrollTo(300 * out.rowPx, 'back to row 300');
  await js("table.key('ArrowDown')");
  await until('the second row in view', 'table.read().active && table.read().active.index === 1 && table.covered()');
  out.revealed = await settled('the keyboard row revealed');
  for (let step = 0; step < 20; step++) {
    await js("table.key('ArrowDown')");
    await until('row ' + (step + 2), 'table.read().active && table.read().active.index === ' + (step + 2));
  }
  out.walked = await settled('walked down');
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
    console.log('cms-table-sticky-chromium: skipped  [needs a Chromium]');
    return;
  }
  const directory = repoPath('node_modules/.stacki-test/cms-table-sticky-chromium');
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
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [path.join(ROOT, 'node_modules')],
    logLevel: 'silent',
  });
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    `<!doctype html><meta charset=utf-8>${SHEETS.map((file) => `<link rel="stylesheet" href="file://${path.join(ROOT, file)}">`).join('')}<style>body{margin:0;background:#191919;color:#f5f5f5;font:12px system-ui}*,*::before,*::after{transition:none!important;animation:none!important}#root{margin:20px}</style><div id="root"></div><script>${PAGE}</script><script defer src="entry.js"></script>`,
  );
  fs.writeFileSync(path.join(directory, 'probe.js'), PROBE);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-cms-sticky-'));
  // The variable must be absent, not empty: an empty value still makes Electron run as plain Node on Windows.
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const run = runElectronProbe(electronPath, [path.join(directory, 'probe.js'), '--use-mock-keychain', `--user-data-dir=${userData}`], { env: environment });
  fs.rmSync(userData, { recursive: true, force: true });
  const line = (run.stdout || '').split('\n').find((text) => text.trim().startsWith('{'));
  if (!line) {
    check('the browser probe ran', false, (run.stderr || run.stdout || '').slice(0, 1200));
  } else {
    const out = JSON.parse(line);
    const { rowPx } = out;
    for (const [name, seen] of Object.entries(out).filter(([name]) => name !== 'rowPx')) {
      check(`${name}: the header stays at the top`, Math.abs(seen.headTop - seen.boxTop) <= 1, JSON.stringify([seen.headTop, seen.boxTop]));
      check(`${name}: no blank band under the header`, seen.blank.length === 0, `blank at ${seen.blank.slice(0, 8)}`);
      // Where each row's place in the collection puts it, the header's own height above the first.
      const headPx = seen.headBottom - seen.headTop;
      const wrong = seen.rows.filter((row) => Math.abs(row.top - (seen.boxTop + headPx + row.index * rowPx - seen.scrollTop)) > 1);
      check(`${name}: every drawn row sits at its place`, wrong.length === 0, JSON.stringify(wrong.slice(0, 4)));
      check(`${name}: a window of rows is drawn`, seen.rows.length < 60, String(seen.rows.length));
    }
    const held = (seen) => seen.rows.some((row) => row.index === 0);
    check('the keyboard row is held while scrolled away', held(out.middle) && held(out.end) && held(out.back), 'row 0');
    check('the last item is reached', out.end.last === COUNT - 1, String(out.end.last));
    const inView = (seen) => seen.active.top >= seen.headBottom - 1 && seen.active.bottom <= seen.viewBottom + 1;
    check('the keyboard brings its row back below the header', inView(out.revealed), JSON.stringify(out.revealed.active));
    check('walking down keeps the row in view', inView(out.walked) && out.walked.active.index === 21, JSON.stringify(out.walked.active));
  }
  if (failures.length > 0) {
    console.error(`cms-table-sticky-chromium: ${failures.length} of ${checked} checks failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`cms-table-sticky-chromium: ${checked} checks passed`);
})();
