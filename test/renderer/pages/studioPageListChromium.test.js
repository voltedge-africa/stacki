// Goal: Studio's page list past 200 rows, drawn a window at a time, keeps real layout and drop places: rows keep the
// spacing a short list has, no undrawn row's space ever shows, every page is reached by scrolling, the open page stays
// in the list, and a page dragged onto a gap lands at the place the line showed, its row kept while the list scrolls
// away from it.
// Method: jsdom has no layout, so Studio's real PageFileList and page order drag are bundled for the browser from
// Studio's source, its `vendor/stacki/` imports resolved to this repository, over generated pages and folders, with the
// app's and Studio's stylesheets, and mounted in one hidden Electron window (mock keychain, throwaway user data). The
// drag is the browser's drag events with a real DataTransfer. Boxes are read once two reads agree, never after a pause.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { build } = require('esbuild');
const { ROOT, repoPath } = require('../../helpers/sources.js');
const { runElectronProbe } = require('../../helpers/electronProbe.js');

const SHEETS = ['src/features/style/tokens.css', 'src/app/styles.css', 'src/ui/controls.css', 'studio/src/app/studio.css'];
const PAGES = 500;

// Studio's sources reach shared code through `vendor/stacki/`, which its assembly fills from this repository.
const vendorFromRepository = {
  name: 'vendor-from-repository',
  setup(bundle) {
    bundle.onResolve({ filter: /\/vendor\/stacki\// }, async (args) => {
      const relative = args.path.slice(args.path.indexOf('/vendor/stacki/') + '/vendor/stacki/'.length);
      const resolved = await bundle.resolve(`./${relative}`, { resolveDir: ROOT, kind: args.kind });
      return resolved.errors.length === 0 ? { path: resolved.path } : { errors: resolved.errors };
    });
  },
};

const ENTRY = `
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { PageFileList } from ${JSON.stringify(repoPath('studio/src/features/pages/PageFileList.tsx'))};
import { usePageOrderDrag } from ${JSON.stringify(repoPath('src/features/pages/usePageOrderDrag.ts'))};

const count = Number(location.hash.slice(1));
const items = Array.from({ length: count }, (_, index) => 'src/pages/page-' + String(index).padStart(4, '0') + '.astro')
  .concat(['src/pages/blog/first.astro', 'src/pages/blog/second.astro']);
window.saved = [];
function Host() {
  const [order, setOrder] = useState({ version: 1, entries: [] });
  const reorder = usePageOrderDrag({ order, enabled: true, save: (next) => { window.saved.push(next.entries); setOrder(next); } });
  return (
    <div style={{ width: 300, height: 500, display: 'flex', flexDirection: 'column' }}>
      <PageFileList items={items} query="" file="src/pages/page-0003.astro" peers={[]} open={() => undefined}
        collection={false} order={order} reorder={reorder} />
    </div>
  );
}
createRoot(document.getElementById('root')).render(<Host />);
`;

// Runs in the page: what the list shows now.
const PAGE = String.raw`
window.list = {
  box() { return document.querySelector('.studio-page-list'); },
  rows() { return [...document.querySelectorAll('.studio-page-list .list-item')]; },
  row(key) { return document.querySelector('.studio-page-list .list-item[data-order-key="' + key + '"]'); },
  keys() { return this.rows().map((row) => row.dataset.orderKey); },
  read() {
    const box = this.box().getBoundingClientRect();
    const inView = (rect) => rect.bottom > box.top + 1 && rect.top < box.bottom - 1;
    const spaces = [...this.box().querySelectorAll(':scope > div[aria-hidden="true"]')]
      .map((space) => space.getBoundingClientRect()).filter((rect) => rect.height > 0 && inView(rect)).length;
    const seen = this.rows().map((row) => ({ key: row.dataset.orderKey, rect: row.getBoundingClientRect() })).filter((row) => inView(row.rect));
    // The room between one row in view and the next: the same everywhere when nothing is left out or laid twice.
    const between = [...new Set(seen.slice(1).map((row, index) => Math.round(row.rect.top - seen[index].rect.bottom)))];
    const covered = seen.length > 0 && seen[0].rect.top <= box.top + 60 && seen.at(-1).rect.bottom >= Math.min(box.bottom, this.box().scrollHeight) - 60;
    return { spaces, between, covered, drawn: this.rows().length, first: seen[0] && seen[0].key, last: seen.at(-1) && seen.at(-1).key,
      scrollTop: this.box().scrollTop, scrollHeight: this.box().scrollHeight, open: this.row('page-0003.astro') !== null };
  },
  transfer: undefined,
  fire(element, type) {
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: this.transfer, clientX: rect.left + 20, clientY: rect.top + rect.height / 2 }));
  },
  gapBefore(key) {
    let element = this.row(key).previousElementSibling;
    return element && element.classList.contains('nav-gap') ? element : null;
  },
  line() {
    const line = document.querySelector('.studio-page-list .nav-gap .drop-indicator');
    if (!line) return null;
    const rect = line.getBoundingClientRect();
    return { middle: rect.top + rect.height / 2, next: line.closest('.nav-gap').nextElementSibling.dataset.orderKey };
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
  const win = new BrowserWindow({ show: false, width: 420, height: 560, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (what, expression) => pollUntil({ what, read: () => js(expression), until: Boolean });
  const load = async (count) => {
    await win.loadURL('file://' + path.join(__dirname, 'index.html') + '?count=' + count + '#' + count);
    await until('the list', 'window.list !== undefined && list.box() !== null && list.rows().length > 0');
  };
  const settled = async (what) => {
    await until(what, 'list.read().covered');
    await waitForSteady({ what, read: () => js('JSON.stringify(list.read())'), until: () => true });
    return JSON.parse(await js('JSON.stringify(list.read())'));
  };
  const out = {};
  await load(100);
  out.short = await settled('the short list');
  await load(${PAGES});
  out.top = await settled('the top');
  out.steps = [];
  // By the box's own position: rows measured above the view move it by what they differ from the estimate.
  const stepsMax = Math.ceil(out.top.scrollHeight / 350);
  for (let step = 0; step < stepsMax; step++) {
    const atEnd = await js('list.box().scrollTop + list.box().clientHeight >= list.box().scrollHeight - 1');
    if (atEnd) break;
    await js('list.box().scrollTop += 350');
    out.steps.push(await settled('step ' + step));
  }
  // Drag the third row in view in the middle of the list onto the gap above the second.
  await js('list.box().scrollTop = 11000');
  await settled('the middle');
  const keys = await js('(() => { const box = list.box().getBoundingClientRect(); return list.rows().filter((row) => row.getBoundingClientRect().top >= box.top + 5).map((row) => row.dataset.orderKey).slice(0, 8); })()');
  out.source = keys[5];
  out.target = keys[1];
  await js('list.transfer = new DataTransfer(); list.fire(list.row(' + JSON.stringify(out.source) + '), "dragstart")');
  // The list scrolls far while the drag is held: the dragged row must still be there to end it.
  await js('list.box().scrollTop = 0');
  await settled('scrolled away mid-drag');
  out.heldWhileDragged = await js('list.row(' + JSON.stringify(out.source) + ') !== null');
  await js('list.box().scrollTop = 11000');
  await settled('back mid-drag');
  await js('list.fire(list.gapBefore(' + JSON.stringify(out.target) + '), "dragover")');
  await until('the line', 'list.line() !== null');
  out.line = await js('list.line()');
  out.edge = await js('list.row(' + JSON.stringify(out.target) + ').getBoundingClientRect().top');
  await js('list.fire(list.gapBefore(' + JSON.stringify(out.target) + '), "drop")');
  await until('the order saved', 'window.saved.length === 1');
  out.saved = await js('window.saved[0]');
  await js('list.row(' + JSON.stringify(out.source) + ') && list.fire(list.row(' + JSON.stringify(out.source) + '), "dragend")');
  out.after = await settled('after the drop');
  out.afterKeys = await js('list.keys()');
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

(async () => {
  const electronPath = (() => {
    try {
      return require('electron');
    } catch {
      return undefined;
    }
  })();
  if (typeof electronPath !== 'string') {
    console.log('studio-page-list-chromium: skipped  [needs a Chromium]');
    return;
  }
  const directory = repoPath('node_modules/.stacki-test/studio-page-list-chromium');
  fs.mkdirSync(directory, { recursive: true });
  const entry = path.join(directory, 'entry.tsx');
  fs.writeFileSync(entry, ENTRY);
  // One React for Studio's sources and the repository's, or hooks would find two.
  const alias = Object.fromEntries(['react', 'react-dom'].map((name) => [name, repoPath(`node_modules/${name}`)]));
  await build({
    entryPoints: [entry],
    outfile: path.join(directory, 'entry.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.svg': 'text', '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.png': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [path.join(ROOT, 'node_modules')],
    alias,
    plugins: [vendorFromRepository],
    logLevel: 'silent',
  });
  const sheets = SHEETS.map((file) => `<link rel="stylesheet" href="file://${path.join(ROOT, file)}">`).join('');
  const bundled = fs.existsSync(path.join(directory, 'entry.css')) ? '<link rel="stylesheet" href="entry.css">' : '';
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    `<!doctype html><meta charset=utf-8>${sheets}${bundled}<style>body{margin:0;background:#191919;color:#f5f5f5;font:12px system-ui}*,*::before,*::after{transition:none!important;animation:none!important}#root{margin:20px}</style><div id="root"></div><script>${PAGE}</script><script defer src="entry.js"></script>`,
  );
  fs.writeFileSync(path.join(directory, 'probe.js'), PROBE);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-page-list-'));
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
    const reads = [out.top, ...out.steps, out.after];
    const shown = (value) => JSON.stringify(value);
    check('a short list draws every row', out.short.drawn === 103, String(out.short.drawn));
    check(
      'a long one draws a window',
      reads.every((read) => read.drawn < 60),
      shown(reads.map((read) => read.drawn).slice(0, 8)),
    );
    check(
      'no undrawn space shows in view',
      reads.every((read) => read.spaces === 0),
      shown(reads.filter((read) => read.spaces > 0).slice(0, 3)),
    );
    // A short list's own spacings (none between rows, a few pixels where a folder's subtree ends) are the only ones.
    check(
      'rows are spaced as in a short list',
      reads.every((read) => read.between.every((space) => out.short.between.includes(space))),
      shown([out.short.between, reads.map((read) => read.between).slice(0, 10)]),
    );
    check('the last page is reached', out.steps.at(-1).last === 'page-0499.astro', shown(out.steps.at(-1)));
    check(
      'the open page stays in the list',
      reads.every((read) => read.open),
      'page-0003',
    );
    check('the dragged row is kept while the list scrolls away', out.heldWhileDragged, out.source);
    check('the line shows in the gap above the target', out.line.next === out.target && Math.abs(out.line.middle - out.edge) <= 4, shown([out.line, out.edge]));
    const at = (key) => out.saved.indexOf(key);
    check(
      'the dropped page lands just before the target',
      at(out.source) >= 0 && at(out.source) === at(out.target) - 1,
      shown([at(out.source), at(out.target)]),
    );
    check('and the list draws it there', out.afterKeys.indexOf(out.source) === out.afterKeys.indexOf(out.target) - 1, shown(out.afterKeys.slice(0, 12)));
  }
  if (failures.length > 0) {
    console.error(`studio-page-list-chromium: ${failures.length} of ${checked} checks failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`studio-page-list-chromium: ${checked} checks passed`);
})();
