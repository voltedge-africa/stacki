// Goal: the one windowing hook (src/ui/useWindowedList.ts) draws only the rows in view and the rows asked to stay,
// whatever the list's size, keeps the list's whole height so every row can be reached, and follows a height change, a
// short list drawn whole, a box that reports no height, and a list inside a scrolling page.
// Method: bundle the hook through esbuild and mount a list that draws its rows as empty elements in jsdom. jsdom lays
// nothing out, so each box's height, content height and scroll position are stated here. "Stays fast" is held by
// counting the rows drawn and the keys asked for, never by the clock.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/windowed-list.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export * from './src/ui/useWindowedList';", resolveDir: ROOT, loader: 'ts' },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['react', 'react-dom'],
  logLevel: 'silent',
});

const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
global.window = dom.window;
for (const name of ['document', 'HTMLElement', 'Element', 'Node', 'Event']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;

// What layout would say, per element: a box's height and content height (`data-view`, `data-content`) and where it is
// scrolled to.
const scrolled = new WeakMap();
for (const [name, read] of [
  ['clientHeight', (element) => Number(element.getAttribute('data-view') ?? 0)],
  ['scrollHeight', (element) => Number(element.getAttribute('data-content') ?? 0)],
]) {
  Object.defineProperty(dom.window.HTMLElement.prototype, name, {
    configurable: true,
    get() {
      return read(this);
    },
  });
}
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTop', {
  configurable: true,
  get() {
    return scrolled.get(this) ?? 0;
  },
  set(value) {
    scrolled.set(this, value);
  },
});

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const create = React.createElement;
const hooks = require(output);

const ROW_PX = 20;
const NONE = [];
let keysAsked = 0;
const rowKey = (index) => {
  keysAsked += 1;
  return index;
};

let latest;
function List({ viewPx, ...options }) {
  const [box, boxRef] = hooks.useElement();
  const windowed = hooks.useWindowedList({ list: undefined, overscan: 5, wholeUpTo: 0, fallbackViewPx: 400, pinned: NONE, rowKey, ...options, scroller: box });
  latest = windowed;
  return create(
    'div',
    { ref: boxRef, 'data-view': viewPx, 'data-content': windowed.totalPx },
    windowed.rows.map((row) => create('div', { key: row.key, 'data-index': row.index })),
  );
}

async function mount(element) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (next) => act(async () => root.render(next));
  await render(element);
  return {
    host,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const scrollTo = (target, element, top) =>
  act(async () => {
    element.scrollTop = top;
    target.dispatchEvent(new dom.window.Event('scroll'));
  });

const drawn = () => latest.rows.map((row) => row.index);

// The drawn rows, the gaps between them and the space after the last always add up to the whole list.
function assertWhole() {
  const used = latest.rows.reduce((sum, row) => sum + row.gapBeforePx + row.sizePx, 0);
  assert.equal(used + latest.afterPx, latest.totalPx);
}

test('100,000 rows draw only the rows in view, keep the whole height and reach both ends', async () => {
  const count = 100_000;
  const app = await mount(create(List, { count, rowSizePx: ROW_PX, viewPx: 600 }));
  const box = app.host.firstChild;
  assert.equal(latest.totalPx, count * ROW_PX);
  assert.equal(drawn()[0], 0);
  assert.ok(drawn().length >= 30 && drawn().length <= 41, `the view and its overscan (${drawn().length})`);
  assertWhole();
  keysAsked = 0;
  await scrollTo(box, box, 50_000 * ROW_PX);
  assert.ok(drawn().includes(50_000));
  assert.ok(drawn().length <= 41);
  assert.ok(keysAsked < 500, `a scroll asks only for the rows it draws (${keysAsked} keys)`);
  assertWhole();
  await act(async () => latest.scrollToIndex(count - 1, 'auto'));
  await scrollTo(box, box, box.scrollTop);
  assert.equal(box.scrollTop, count * ROW_PX - 600);
  assert.equal(drawn().at(-1), count - 1);
  await app.unmount();
});

test('pinned rows are drawn wherever the view is, with the space between them kept', async () => {
  const pinned = [0, 999, undefined, -1, 5_000];
  const app = await mount(create(List, { count: 1_000, rowSizePx: ROW_PX, viewPx: 200, pinned }));
  const box = app.host.firstChild;
  await scrollTo(box, box, 500 * ROW_PX);
  assert.equal(drawn()[0], 0, 'a pinned row above the view');
  assert.equal(drawn().at(-1), 999, 'and one below it');
  assert.equal(latest.rows[1].gapBeforePx, (latest.rows[1].index - 1) * ROW_PX);
  assert.ok(!drawn().includes(5_000), 'an index past the end is ignored');
  assert.equal(latest.rows[0].heldOnly, true, 'a row outside the view is marked as held');
  assert.equal(latest.rows.at(-1).heldOnly, true);
  assert.equal(latest.rows.find((row) => row.index === 500).heldOnly, false);
  assertWhole();
  await app.unmount();
});

test('a new row height or count lays the list out again', async () => {
  const app = await mount(create(List, { count: 1_000, rowSizePx: ROW_PX, viewPx: 200 }));
  await app.render(create(List, { count: 1_000, rowSizePx: 40, viewPx: 200 }));
  assert.equal(latest.totalPx, 40_000);
  assert.equal(latest.rows[1].startPx, 40);
  const mixed = (index) => (index === 0 ? 10 : ROW_PX);
  await app.render(create(List, { count: 100, rowSizePx: mixed, viewPx: 200 }));
  assert.equal(latest.totalPx, 10 + 99 * ROW_PX);
  assert.equal(latest.rows[1].startPx, 10);
  await app.render(create(List, { count: 0, rowSizePx: ROW_PX, viewPx: 200 }));
  assert.deepEqual(latest.rows, []);
  assert.equal(latest.totalPx, 0);
  assert.equal(latest.afterPx, 0);
  await app.unmount();
});

test('a short list draws whole; a box with no height draws as if it had the fallback', async () => {
  const whole = await mount(create(List, { count: 300, rowSizePx: ROW_PX, viewPx: 100, wholeUpTo: 300 }));
  assert.equal(drawn().length, 300);
  assertWhole();
  await whole.unmount();
  const hidden = await mount(create(List, { count: 1_000, rowSizePx: ROW_PX, viewPx: 0 }));
  assert.equal(drawn().length, 400 / ROW_PX + 5);
  await hidden.unmount();
});

test('a list in a scrolling page follows the page, from where the list starts', async () => {
  const page = document.documentElement;
  page.setAttribute('data-view', '200');
  page.setAttribute('data-content', String(1_000 * ROW_PX + 300));
  const rect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  // The list starts 300px down the page.
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const top = (this === page ? 0 : 300) - page.scrollTop;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top };
  };
  function PageList() {
    const [list, listRef] = hooks.useElement();
    const box = hooks.useScrollBox(list);
    latest = hooks.useWindowedList({
      count: 1_000,
      rowSizePx: ROW_PX,
      rowKey,
      scroller: box,
      list,
      overscan: 0,
      wholeUpTo: 0,
      fallbackViewPx: 200,
      pinned: NONE,
    });
    return create('ol', { ref: listRef });
  }
  try {
    const app = await mount(create(PageList));
    await scrollTo(document, page, 300 + 100 * ROW_PX);
    assert.equal(latest.rows[0].index, 100);
    assert.equal(latest.rows[0].startPx, 100 * ROW_PX, "offsets are from the list's start");
    assertWhole();
    await app.unmount();
  } finally {
    dom.window.HTMLElement.prototype.getBoundingClientRect = rect;
    page.scrollTop = 0;
    page.removeAttribute('data-view');
    page.removeAttribute('data-content');
  }
});

// The observer the library measures rows with: the test says when a row has a new size.
const observers = [];
function useFakeResizeObserver() {
  dom.window.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) {
      this.targets.add(target);
    }
    unobserve(target) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
  };
}

const resize = (element, sizePx) =>
  act(async () => {
    element.setAttribute('data-height', String(sizePx));
    for (const observer of observers) {
      if (observer.targets.has(element)) {
        observer.callback([{ target: element, borderBoxSize: [{ blockSize: sizePx, inlineSize: 0 }] }]);
      }
    }
  });

test('measured rows take their own height, and a row above the view that grows leaves the view where it was', async () => {
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return Number(this.getAttribute('data-height') ?? 0);
    },
  });
  const original = dom.window.ResizeObserver;
  useFakeResizeObserver();
  // Rows are estimated at 20px; row 1 is really 50px tall.
  const heightOf = (index) => (index === 1 ? 50 : ROW_PX);
  function Measured() {
    const [box, boxRef] = hooks.useElement();
    latest = hooks.useWindowedList({
      count: 1_000,
      rowSizePx: ROW_PX,
      rowKey,
      scroller: box,
      list: undefined,
      overscan: 5,
      wholeUpTo: 0,
      fallbackViewPx: 200,
      pinned: NONE,
    });
    return create(
      'div',
      { ref: boxRef, 'data-view': 200, 'data-content': latest.totalPx },
      latest.rows.map((row) => create('div', { key: row.key, ref: latest.measureRow, 'data-index': row.index, 'data-height': heightOf(row.index) })),
    );
  }
  try {
    const app = await mount(create(Measured));
    const box = app.host.firstChild;
    assert.equal(latest.totalPx, 1_000 * ROW_PX + 30, 'a row is as tall as it measures');
    assert.equal(latest.rows[2].startPx, ROW_PX + 50);
    await scrollTo(box, box, 50 * ROW_PX + 30);
    const firstSeen = () => latest.rows.find((row) => row.startPx + row.sizePx > box.scrollTop);
    const seen = firstSeen();
    const offsetPx = seen.startPx - box.scrollTop;
    const above = box.querySelector(`[data-index="${seen.index - 3}"]`);
    await resize(above, 60);
    assert.equal(latest.totalPx, 1_000 * ROW_PX + 30 + 40);
    assert.equal(box.scrollTop, 50 * ROW_PX + 30 + 40, 'the box is scrolled by what the row grew');
    assert.equal(firstSeen().index, seen.index);
    assert.equal(firstSeen().startPx - box.scrollTop, offsetPx, 'the row at the top of the view has not moved');
    await app.unmount();
  } finally {
    dom.window.ResizeObserver = original;
    delete dom.window.HTMLElement.prototype.offsetHeight;
  }
});

test('the row an event is in is read from data-index', () => {
  const row = document.createElement('div');
  row.setAttribute('data-index', '7');
  const child = row.appendChild(document.createElement('button'));
  assert.equal(hooks.rowIndexOf(child), 7);
  assert.equal(hooks.rowIndexOf(document.createElement('div')), undefined);
  assert.equal(hooks.rowIndexOf(dom.window), undefined);
});
