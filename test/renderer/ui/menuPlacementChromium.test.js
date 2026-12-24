// Goal: every menu drawn by MenuShell (src/ui/Menu.tsx) opens where it should and stays inside the window. Under its button with the
// edges lined up; above it when there is no room below; a right-click menu at the pointer, moved only as far as the window needs;
// a submenu beside its row, on the other side when the first has no room; and a list longer than its room scrolls, opened on its
// checked row. A menu that hangs off the window or covers its own button hides rows a person cannot reach.
//
//   node test/renderer/ui/menuPlacementChromium.test.js
//
// Method: run under the Electron binary, because placement is layout and jsdom has none. The real components are bundled and opened
// one at a time from buttons at the window's edges, by real clicks and moves, and their boxes are read once nothing is animating.
// Every wait is for a condition and bounded.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildSync } = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');

const WINDOW = { width: 700, height: 500 };
const HARNESS = `
import ${JSON.stringify(repoPath('src/app/styles.css'))};
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Menu, { useMenuTrigger } from ${JSON.stringify(repoPath('src/ui/Menu.tsx'))};
import MoreMenu from ${JSON.stringify(repoPath('src/ui/MoreMenu.tsx'))};
import { ContextMenu } from ${JSON.stringify(repoPath('src/features/structure/StructureContextMenu.tsx'))};
const noop = () => {};
const list = (count, checked) => Array.from({ length: count }, (_, index) => ({ kind: 'item', id: 'i' + index, label: 'Row ' + index, checked: index === checked, onSelect: noop }));
const nested = [...list(4, 0), { kind: 'submenu', id: 'sub', label: 'Sub', entries: list(3, 1) }];
function Trigger({ id, entries, placement, style }) {
  const trigger = useMenuTrigger();
  return (
    <span style={{ position: 'absolute', ...style }}>
      <button id={id} ref={trigger.ref} onClick={trigger.toggle}>{id}</button>
      <Menu open={trigger.open} anchor={trigger.anchor} entries={entries} placement={placement} label={id} onClose={trigger.close} />
    </span>
  );
}
const node = { component: false, canOpen: false, openCanvas: 'absent', canSetDefaults: false, canWrapBox: true, canWrapLink: true, plainText: false, canConvertDiv: false, canConvertSpan: false, canPaste: true, canCut: true, canCopy: true, canDuplicate: true, canDelete: true, canUnlink: false, protectedNode: false, addToChat: 'absent' };
function Page() {
  const [at, setAt] = useState(undefined);
  return (
    <div style={{ position: 'fixed', inset: 0 }} onContextMenu={(event) => { event.preventDefault(); setAt({ left: event.clientX, top: event.clientY, nodeId: 'n' }); }}>
      <Trigger id="start" entries={nested} placement="below-start" style={{ left: 20, top: 20 }} />
      <Trigger id="end" entries={nested} placement="below-end" style={{ right: 20, top: 20 }} />
      <Trigger id="low" entries={nested} placement="below-start" style={{ left: 20, bottom: 20 }} />
      <Trigger id="long" entries={list(80, 40)} placement="below-start" style={{ left: 250, top: 20 }} />
      <span id="more" style={{ position: 'absolute', left: 200, top: 200 }}><MoreMenu items={[{ label: 'One' }, { label: 'Two' }]} /></span>
      {at && <ContextMenu {...node} position={at} onClose={() => setAt(undefined)} onAction={() => setAt(undefined)} />}
    </div>
  );
}
createRoot(document.getElementById('root')).render(<Page />);
`;

const PROBE = (directory) => `
const { app, BrowserWindow } = require('electron');
const path = require('path');
const { MOTION_SETTLED_EXPRESSION, waitFor } = require(${JSON.stringify(repoPath('test/helpers/waitFor.js'))});
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: ${WINDOW.width}, height: ${WINDOW.height}, useContentSize: true, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const page = (code) => win.webContents.executeJavaScript(code);
  const output = {};
  const boxes = () => page(\`(() => {
    const box = (element) => { const { left, top, right, bottom, width } = element.getBoundingClientRect(); return { left, top, right, bottom, width }; };
    return [...document.querySelectorAll('[role=menu]')].map((menu) => {
      const checked = menu.querySelector('[aria-checked=true]');
      return { ...box(menu), scrolls: menu.scrollHeight > menu.clientHeight + 1, checked: checked ? box(checked) : undefined };
    });
  })()\`);
  const menusAtRest = async (count) => {
    await waitFor({ what: count + ' open menus', read: () => page("document.querySelectorAll('[role=menu]').length"), until: (length) => length === count });
    await page('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    await waitFor({ what: 'the menus at rest', read: () => page(MOTION_SETTLED_EXPRESSION), until: (rest) => rest === true });
  };
  const centre = (selector) => page('(() => { const b = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()');
  const press = (point, button = 'left') => {
    win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    win.webContents.sendInputEvent({ type: 'mouseDown', button, clickCount: 1, ...point });
    win.webContents.sendInputEvent({ type: 'mouseUp', button, clickCount: 1, ...point });
  };
  const key = (keyCode) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };
  const close = async () => {
    for (let open = await page("document.querySelectorAll('[role=menu]').length"); open > 0; open -= 1) {
      key('Escape');
      await menusAtRest(open - 1);
    }
  };
  try {
    await win.loadFile(path.join(${JSON.stringify(directory)}, 'host.html'));
    await waitFor({ what: 'the page', read: () => page("document.querySelector('#more button') !== null"), until: (drawn) => drawn === true });
    win.webContents.focus();
    for (const [name, selector, submenu] of [['start', '#start', true], ['end', '#end', true], ['low', '#low', false], ['long', '#long', false], ['more', '#more button', false]]) {
      const anchor = await page('(() => { const { left, top, right, bottom } = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { left, top, right, bottom }; })()');
      press(await centre(selector));
      await menusAtRest(1);
      if (submenu) {
        key('End');
        key('Right');
        await menusAtRest(2);
      }
      output[name] = { anchor, menus: await boxes() };
      await close();
    }
    for (const [name, point] of [['pointer', { x: 60, y: 90 }], ['corner', { x: 690, y: 490 }]]) {
      press(point, 'right');
      await menusAtRest(1);
      output[name] = { point, menus: await boxes() };
      await close();
    }
  } catch (error) {
    output.error = String(error && error.stack ? error.stack : error);
  }
  console.log('RESULT ' + JSON.stringify(output));
  app.exit(0);
});
`;

const failures = [];
let checked = 0;
function check(what, condition, detail) {
  checked += 1;
  if (!condition) {
    failures.push(`${what}: ${JSON.stringify(detail)}`);
  }
}
const near = (left, right) => Math.abs(left - right) <= 1;
const EDGE_PX = 8;

function verify(result) {
  for (const [name, { menus }] of Object.entries(result)) {
    for (const menu of menus) {
      const inside =
        menu.left >= EDGE_PX - 1 && menu.top >= EDGE_PX - 1 && menu.right <= WINDOW.width - EDGE_PX + 1 && menu.bottom <= WINDOW.height - EDGE_PX + 1;
      check(`${name}: the menu is inside the window`, inside, menu);
    }
  }
  const { start, end, low, long, more, pointer, corner } = result;
  check('start: under its button, left edges aligned', near(start.menus[0].left, start.anchor.left) && start.menus[0].top > start.anchor.bottom, start);
  check('start: the submenu opens to the right of its menu', start.menus[1].left > start.menus[0].right - 12, start.menus);
  check('end: under its button, right edges aligned', near(end.menus[0].right, end.anchor.right) && end.menus[0].top > end.anchor.bottom, end);
  check('end: with no room on the right the submenu opens on the left', end.menus[1].right < end.menus[0].left + 12, end.menus);
  check('low: with no room below it opens above its button', low.menus[0].bottom < low.anchor.top, low);
  check('long: it scrolls and leaves its button clear', long.menus[0].scrolls && long.menus[0].top > long.anchor.bottom, long);
  const row = long.menus[0].checked;
  check('long: it opens on its checked row', row !== undefined && row.top >= long.menus[0].top && row.bottom <= long.menus[0].bottom, long.menus[0]);
  check('more: under its button, right edges aligned', near(more.menus[0].right, more.anchor.right) && more.menus[0].top > more.anchor.bottom, more);
  check(
    'pointer: the right-click menu opens at the pointer',
    near(pointer.menus[0].left, pointer.point.x) && near(pointer.menus[0].top, pointer.point.y),
    pointer,
  );
  check(
    'corner: near the corner it moves only as far as it must',
    near(corner.menus[0].right, WINDOW.width - EDGE_PX) && near(corner.menus[0].bottom, WINDOW.height - EDGE_PX),
    corner,
  );
}

(() => {
  let electronPath;
  try {
    electronPath = require('electron');
  } catch {
    electronPath = undefined;
  }
  if (typeof electronPath !== 'string') {
    console.log('menu-placement: skipped  [needs a Chromium — see test/renderer/style/computedColor.test.js]');
    return;
  }
  const directory = repoPath('node_modules/.stacki-test/menu-placement-chromium');
  fs.mkdirSync(directory, { recursive: true });
  buildSync({
    stdin: { contents: HARNESS, resolveDir: repoPath('.'), loader: 'jsx' },
    outfile: path.join(directory, 'harness.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.woff2': 'dataurl', '.svg': 'dataurl' },
    logLevel: 'silent',
  });
  fs.writeFileSync(
    path.join(directory, 'host.html'),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="harness.css"><div id="root"></div><script src="harness.js"></script>',
  );
  const probe = path.join(directory, 'probe.js');
  fs.writeFileSync(probe, PROBE(directory));
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(electronPath, [probe], { encoding: 'utf8', timeout: 90_000, env: environment });
  const line = (run.stdout ?? '').split('\n').find((text) => text.startsWith('RESULT '));
  if (line === undefined) {
    throw new Error(`the probe reported nothing: ${run.stderr ?? ''} ${run.error ?? ''}`);
  }
  const { error, ...result } = JSON.parse(line.slice('RESULT '.length));
  if (error !== undefined) {
    throw new Error(error);
  }
  verify(result);
  if (failures.length > 0) {
    console.error(`menu-placement: ${failures.length} of ${checked} failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`menu-placement: ${checked} passed  [real layout]`);
})();
