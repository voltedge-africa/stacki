// The selector well while it is still filling.
//
//   node test/renderer/style/selectorWell.test.js
//
// The well is a black box that holds one chip per selector styling the element.
// Empty, it says "nothing styles this" — and it is empty for the same seconds the
// scan takes, so the panel confidently gave the wrong answer and then quietly
// changed it. These check that the wait shows as a wait: a spinner while the scan
// is running and there is nothing to show yet, and nothing extra once there is
// (or once the scan is done and the answer really is none). It also verifies
// that a chip whose class is written in the component's markup gets the green class.
//
// In two halves, because the first version of this only had the first one and the
// spinner still never appeared in the app: the well rendered it correctly, and was
// never told to. So the second half mounts the whole panel over a stylesheet read
// that answers late, and watches the well fill.

const fs = require('fs');
const path = require('path');
const { ROOT, repoPath } = require('../../helpers/sources.js');
const { pollUntil } = require('../../helpers/waitFor.js');

// The panel's debounces and follow-ups run on one-shot window timers. Tracking them lets a test
// wait until none is pending. A second or more is a deadline or a lingering notice, not tracked.
const pendingTimers = new Set();
function trackTimers(win) {
  const set = win.setTimeout.bind(win);
  const clear = win.clearTimeout.bind(win);
  win.setTimeout = (callback, ms, ...args) => {
    const id = set(() => {
      pendingTimers.delete(id);
      callback(...args);
    }, ms);
    if ((ms ?? 0) < 1000) {
      pendingTimers.add(id);
    }
    return id;
  };
  win.clearTimeout = (id) => {
    pendingTimers.delete(id);
    clear(id);
  };
}

const failures = [];
let checked = 0;
const check = (what, condition, detail) => {
  checked++;
  if (!condition) {
    failures.push(`  ${what}${detail ? `\n    ${detail}` : ''}`);
  }
};

(async () => {
  const esbuild = require('esbuild');
  const buildDirectory = repoPath('node_modules/.stacki-test');
  fs.mkdirSync(buildDirectory, { recursive: true });
  const bundlePath = path.join(buildDirectory, 'selector-well.bundle.js');
  await esbuild.build({
    stdin: {
      contents: `
        export { SelectorPicker } from './src/features/style/EmbedEditor'
        export { listMatchedSelectors } from './src/features/style/model/resolved'
        export { selectorDependsOnAncestor } from './src/features/style/model/selectors'
      `,
      resolveDir: ROOT,
      loader: 'tsx',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
    loader: { '.css': 'empty' },
    logLevel: 'silent',
  });

  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  global.window = dom.window;
  global.Window = dom.window.Window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.HTMLElement = dom.window.HTMLElement;
  global.Element = dom.window.Element;
  global.Node = dom.window.Node;
  global.getComputedStyle = dom.window.getComputedStyle;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.ResizeObserver = dom.window.ResizeObserver;
  // The well's Hide toggles are the person's preference, kept in storage across
  // projects (toolPreferences.ts). Off by default; this person has both on, so
  // the folding below starts from hidden, and each toggle is remembered.
  const stored = new Map([['stacki.styleEditor.selectorFilters', JSON.stringify({ hideGlobals: true, hideInherited: true })]]);
  global.localStorage = {
    getItem: (key) => stored.get(key),
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  };
  global.MutationObserver = dom.window.MutationObserver;
  global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  global.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  dom.window.Range.prototype.getClientRects = () => [];
  dom.window.Range.prototype.getBoundingClientRect = () => ({
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });

  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { act } = require('react');
  const { SelectorPicker, listMatchedSelectors, selectorDependsOnAncestor } = require(bundlePath);

  const CHIPS = [
    { key: 'a', text: 'html.theme-dark', fromComponent: true, inComponentMarkup: true },
    // CSS in a component, class not written in its markup: not the component's.
    { key: 'b', text: '.theme-dark', fromComponent: true },
  ];
  const reactRoot = createRoot(document.getElementById('root'));
  const show = async (props) =>
    act(async () => {
      reactRoot.render(
        React.createElement(SelectorPicker, {
          selectors: [],
          suggestions: [],
          activeSelector: '',
          activePicked: false,
          busy: false,
          loading: false,
          onSelect: () => {},
          onDeselect: () => {},
          onAdd: () => {},
          ...props,
        }),
      );
    });
  const spinner = () => document.querySelector('.embed-editor_selector-loading');
  const chips = () => document.querySelectorAll('.embed-editor_selector-chip').length;

  await show({ loading: true });
  check('an empty well says it is still counting', spinner() !== null);
  check('and says so in words, for a screen reader', /finding/i.test(spinner()?.textContent || ''), spinner()?.textContent);
  check('with no chips beside it', chips() === 0, `${chips()} chips`);

  await show({ loading: true, selectors: CHIPS });
  check('chips that have arrived show without a spinner', spinner() === null && chips() === 2, `${chips()} chips`);

  await show({ loading: false, selectors: [] });
  check('a finished scan with no selectors shows an empty well', spinner() === null && chips() === 0);

  await show({ loading: false, selectors: CHIPS });
  check('and a finished one with selectors shows them', spinner() === null && chips() === 2, `${chips()} chips`);
  const renderedChips = [...document.querySelectorAll('.embed-editor_selector-chip')];
  check('a component selector receives the green component class', renderedChips[0]?.classList.contains('is-component') === true, renderedChips[0]?.className);
  check(
    'a chip whose CSS is in a component but whose class is not in its markup is not green',
    renderedChips[1]?.classList.contains('is-component') === false,
    renderedChips[1]?.className,
  );
  check(
    'component provenance is included in the accessible name',
    renderedChips[0]?.getAttribute('aria-label') === 'html.theme-dark, component selector',
    renderedChips[0]?.getAttribute('aria-label'),
  );
  check('an inactive selector exposes its unpressed state', renderedChips[0]?.getAttribute('aria-pressed') === 'false');
  await show({ loading: false, selectors: CHIPS, activeSelector: 'html.theme-dark' });
  check('the selected selector exposes its pressed state', document.querySelector('.embed-editor_selector-chip')?.getAttribute('aria-pressed') === 'true');
  let defaultDeselections = 0;
  let defaultSelections = 0;
  await show({
    loading: false,
    selectors: CHIPS,
    activeSelector: 'html.theme-dark',
    onDeselect: () => {
      defaultDeselections += 1;
    },
    onSelect: () => {
      defaultSelections += 1;
    },
  });
  await act(async () => document.querySelector('.embed-editor_selector-chip')?.click());
  check(
    'the initially active selector deselects on its first click',
    defaultDeselections === 1 && defaultSelections === 0,
    `${defaultDeselections} deselections, ${defaultSelections} selections`,
  );

  check('an ancestor selector is classified as inherited', selectorDependsOnAncestor('.layout > .heading') === true);
  check('a sibling condition inside :has does not become inherited', selectorDependsOnAncestor('.heading:has(+ .text)') === false);
  check('a sibling selector is not described as a parent relationship', selectorDependsOnAncestor('.eyebrow + .heading') === false);

  const CATEGORY_CHIPS = [
    { key: 'direct', text: '.heading:has(+ .text)', fromComponent: true, inComponentMarkup: true },
    { key: 'tag', text: 'h1', fromComponent: false },
    { key: 'state', text: ':focus-visible', fromComponent: false },
    { key: 'parent', text: '.hero .heading', fromComponent: true, inComponentMarkup: true },
  ];
  let visibleSelectors = [];
  await show({
    loading: false,
    selectors: CATEGORY_CHIPS,
    onVisibleSelectorsChange: (selectors) => {
      visibleSelectors = [...selectors];
    },
  });
  check('global selectors are hidden initially', chips() === 1, `${chips()} chips`);
  check(
    'the picker reports only selectors visible with both filters closed',
    visibleSelectors.join('|') === '.heading:has(+ .text)',
    visibleSelectors.join('|'),
  );
  const filterLabel = (name) => [...document.querySelectorAll('.embed-editor_selector-filter')].find((label) => label.textContent.includes(name));
  check('tag and broad-state selectors are counted as global', filterLabel('global')?.textContent.includes('(2)') === true, filterLabel('global')?.textContent);
  check(
    'parent-qualified selectors are counted as inherited',
    filterLabel('inherited')?.textContent.includes('(1)') === true,
    filterLabel('inherited')?.textContent,
  );

  await act(async () => filterLabel('global')?.querySelector('input')?.click());
  const globalChips = [...document.querySelectorAll('.embed-editor_selector-chip')];
  check('revealing globals adds both grey chips', globalChips.length === 3);
  check(
    'the visible-selector report follows the global checkbox',
    visibleSelectors.includes('h1') && visibleSelectors.includes(':focus-visible'),
    visibleSelectors.join('|'),
  );
  check('a tag selector receives the global grey class', globalChips.find((chip) => chip.textContent === 'h1')?.classList.contains('is-global') === true);
  check('a tag selector is a plain chip', globalChips.find((chip) => chip.textContent === 'h1')?.classList.contains('is-plain') === true);
  check('a bare pseudo is a plain chip', globalChips.find((chip) => chip.textContent === ':focus-visible')?.classList.contains('is-plain') === true);
  check(
    'a global selector is named for assistive technology',
    globalChips.find((chip) => chip.textContent === 'h1')?.getAttribute('aria-label') === 'h1, global selector',
  );

  await act(async () => filterLabel('global')?.querySelector('input')?.click());
  await act(async () => filterLabel('inherited')?.querySelector('input')?.click());
  const inheritedChip = [...document.querySelectorAll('.embed-editor_selector-chip')].find((chip) => chip.textContent === '.hero .heading');
  check('an ancestor-qualified selector receives the inherited class', inheritedChip?.classList.contains('is-inherited') === true, inheritedChip?.className);
  check(
    'an inherited selector with a class is a class chip, not a plain one',
    inheritedChip?.classList.contains('is-class') === true,
    inheritedChip?.className,
  );
  check(
    'grey category naming preserves component provenance',
    inheritedChip?.getAttribute('aria-label') === '.hero .heading, inherited and component selector',
    inheritedChip?.getAttribute('aria-label'),
  );

  // The same selector may be authored globally and inside a component. The chip is
  // deduplicated, but it keeps its component source if any matching source is one
  // (where an edit is saved; the color follows the markup, componentMarkup.ts).
  const matchedRule = (text, fromComponent, order) => ({
    rule: {
      declarations: [{ prop: 'color' }],
      selectorText: text,
      atContext: [],
      fromComponent,
    },
    matchedSelectors: [{ text, specificity: [0, 1, 0], pseudoElement: undefined }],
    order,
  });
  const listed = listMatchedSelectors(
    {
      base: [matchedRule('.shared', false, 0), matchedRule('.shared', true, 1), matchedRule('.global', false, 2)],
      conditional: [],
    },
    '',
  );
  check('component provenance survives selector deduplication', listed.find((selector) => selector.text === '.shared')?.fromComponent === true);
  check('ordinary stylesheet provenance remains ordinary', listed.find((selector) => selector.text === '.global')?.fromComponent === false);

  // A global selector (`:target`, `*`) is folded away unless asked for — the well
  // then has nothing in it, and the scan is over, so it must not spin forever.
  await show({ loading: false, selectors: [{ key: 'g', text: ':focus-visible' }] });
  check('a folded-away global leaves the well quiet', spinner() === null && chips() === 0, `${chips()} chips`);

  // --- the whole panel, from a cold open ------------------------------------
  //
  // What the panel does on a real open, in order: it mounts and scans before the
  // project's stylesheet list has been fetched, reads nothing, matches nothing,
  // and calls itself ready. The list lands a moment later. Until this, the well
  // stayed empty and silent through all of it — the panel only noticed the files
  // on its next background refresh, throttled to 4s, which is exactly how long a
  // layout's well sat blank while the CSS that styles it was there on disk.
  const panelBundle = path.join(buildDirectory, 'panel-mount.bundle.js');
  await esbuild.build({
    stdin: {
      contents: `
        export { default as EmbedEditor } from './src/features/style/EmbedEditor'
        export { setHost } from './src/features/style/model/host'
        export { setCanvasFrame } from './src/editor/canvasQuery.ts'
        export { EditorView } from '@codemirror/view'
      `,
      resolveDir: ROOT,
      loader: 'tsx',
    },
    outfile: panelBundle,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
    loader: { '.css': 'empty' },
    logLevel: 'silent',
  });

  const READ_MS = 250;
  const SHEET = {
    rel: 'src/styles/main.css',
    name: 'main.css',
    path: '/p/src/styles/main.css',
    size: 10,
  };
  let styleWriteCount = 0;
  let writtenCss = '';
  // The stylesheet on disk: a read returns what it holds when the read is made, and a write replaces it. A fake that
  // ignored writes made the panel's background refresh (every 4s, which a loaded runner reaches before the edit below)
  // read the old rule back over the edit: the color field went back to red (macOS CI, run 49010356124).
  let fileCss = 'section { margin: 0 } div { display: block } .card { color: red }';
  dom.window.avb = {
    onCssChanged: () => () => {},
    listStyleFiles: async () => ({ files: [] }),
    listAstroStyleFiles: async () => ({ files: [] }),
    listAssets: async () => ({ entries: [] }),
    readStyleFile: () => {
      const css = fileCss;
      return new Promise((resolve) => dom.window.setTimeout(() => resolve({ css }), READ_MS));
    },
    writeStyleFile: async ({ css }) => {
      styleWriteCount += 1;
      writtenCss = css;
      fileCss = css;
    },
  };

  trackTimers(dom.window);
  const { EditorView, EmbedEditor, setHost, setCanvasFrame } = require(panelBundle);
  // A classless element, so the well holds only what the stylesheets earn — an
  // element's own class gets a chip either way, which would hide the empty case.
  const NODES = [
    { id: 'n1', kind: 'element', name: 'section', props: {} },
    { id: 'n2', kind: 'element', name: 'div', props: { class: { type: 'string', value: 'card' } } },
  ];
  setHost({
    projectPath: '/p',
    nodes: NODES,
    selectedId: 'n1',
    files: [], // not listed yet — the fetch is still in flight
    astroFiles: [],
    renderedClasses: [],
    pathOf: () => '0.1',
  });

  const panel = document.createElement('div');
  document.body.appendChild(panel);
  // No act(): the panel is deliberately watched mid-flight, which is the one
  // state act() exists to skip past.
  global.IS_REACT_ACT_ENVIRONMENT = false;
  const panelRoot = createRoot(panel);
  panelRoot.render(React.createElement(EmbedEditor));
  const panelChips = () => [...panel.querySelectorAll('.embed-editor_selector-chip')];
  const panelSpinner = () => panel.querySelector('.embed-editor_selector-loading');
  // Every step below waits on the state its checks read (bounded polls, test/helpers/waitFor.js) rather than a fixed
  // pause: on a loaded runner the panel's write, re-read and re-render took longer than a pause guessed (macOS CI,
  // run 49010356124: the color field still read red after the edit had been written). A state that never comes
  // fails its check with the last value seen.
  const settle = async (what, read, until, pollCountMax) =>
    (await pollUntil({ what, read, until, ...(pollCountMax === undefined ? {} : { pollCountMax }) })).value;
  // The next task, a boundary rather than a guess: React has handled the event dispatched before it.
  const nextTask = () => new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  const chipPressed = (text) =>
    panelChips()
      .find((chip) => chip.textContent === text)
      ?.getAttribute('aria-pressed');

  await settle(
    'the panel mounted and settled',
    () => ({ well: panel.querySelector('.embed-editor_selector-well') !== null, spinner: panelSpinner() !== null }),
    (state) => state.well && !state.spinner,
  );
  check('the panel mounts', panel.querySelector('.embed-editor_selector-well') !== null);
  const cssCodeToggle = () => panel.querySelector('.embed-editor_css-code-toggle');
  check('the CSS Code section starts closed', cssCodeToggle()?.getAttribute('aria-expanded') === 'false');
  check('a project with no stylesheets to read settles empty', panelChips().length === 0, `${panelChips().length} chips`);
  check('and does not pretend to be waiting', panelSpinner() === null);

  // The list arrives, after the panel already called itself ready. The read answers READ_MS later, so the spinner
  // stands for at least that long.
  setHost({ files: [SHEET] });
  await settle('the spinner for the offered stylesheet', panelSpinner, (spinner) => spinner !== null);
  check('the well waits on stylesheets it has just been offered', panelSpinner() !== null);
  check('with nothing in it yet', panelChips().length === 0, `${panelChips().length} chips`);

  // Sixty polls are three seconds at least: still inside the 4s refresh throttle it used to wait out.
  await settle(
    'the scan of the landed stylesheet',
    () => ({ filter: panel.querySelector('.embed-editor_selector-filter')?.textContent ?? '', spinner: panelSpinner() !== null }),
    (state) => state.filter.includes('(1)') && !state.spinner,
    60,
  );
  check('the global rule is counted after the stylesheet lands', panel.querySelector('.embed-editor_selector-filter')?.textContent.includes('(1)') === true);
  check('the global rule stays folded initially', panelChips().length === 0);
  check('and the spinner goes with the completed scan', panelSpinner() === null);

  panel.querySelector('.embed-editor_selector-filter input')?.click();
  await settle(
    'the revealed global chip',
    () => panelChips()[0]?.textContent,
    (text) => text === 'section',
  );
  check('revealing globals shows the stylesheet selector', panelChips()[0]?.textContent === 'section', panelChips()[0]?.textContent);
  panelChips()[0]?.click();
  await settle(
    'the section chip deselected',
    () => chipPressed('section'),
    (pressed) => pressed === 'false',
  );
  panelChips()[0]?.click();
  await settle(
    'the section chip picked again',
    () => panel.querySelector('.embed-editor_css-code-source')?.textContent,
    (source) => source !== undefined,
  );
  check(
    'a picked selector names the file its CSS comes from',
    panel.querySelector('.embed-editor_css-code-source')?.textContent === 'src/styles/main.css',
    panel.querySelector('.embed-editor_css-code-source')?.textContent,
  );
  cssCodeToggle()?.click();
  await settle(
    'the CSS Code section open',
    () => cssCodeToggle()?.getAttribute('aria-expanded'),
    (expanded) => expanded === 'true',
  );
  check('the CSS Code section opens on request', cssCodeToggle()?.getAttribute('aria-expanded') === 'true');
  panel.querySelector('.embed-editor_css-code-source')?.click();
  await settle(
    'the CSS Code section closed',
    () => cssCodeToggle()?.getAttribute('aria-expanded'),
    (expanded) => expanded === 'false',
  );
  check('clicking the filename closes the whole CSS Code disclosure', cssCodeToggle()?.getAttribute('aria-expanded') === 'false');
  cssCodeToggle()?.click();
  await settle(
    'the CSS Code section open again',
    () => cssCodeToggle()?.getAttribute('aria-expanded'),
    (expanded) => expanded === 'true',
  );

  // --- a nested selector keeps the text it was typed as ----------------------
  {
    const well = panel.querySelector('.embed-editor_selector-well');
    well.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    const field = await settle(
      'the add field',
      () => panel.querySelector('.embed-editor_selector-add'),
      (element) => element !== null,
    );
    check('the well opens its add field', field !== null);
    field.focus();
    await nextTask();
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(field, 'section.send {.list}');
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await nextTask();
    field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const typedChips = await settle(
      'the typed chip',
      () => panelChips().map((chip) => chip.textContent),
      (texts) => texts.includes('section.send {.list}'),
    );
    check('a typed nested selector stays as typed on its chip', typedChips.includes('section.send {.list}'), typedChips.join(' | '));
    field.blur();
    await nextTask();
  }

  // --- and on the next element, with the stylesheets already read -----------
  //
  // Source-known classes are not shown while the canvas is still answering what
  // the element renders as: the source matcher cannot see rules only the page
  // matches, so its list was a stage that the answer then changed (a chip flipping
  // to a plain field and back). The well holds a chip-shaped placeholder until the
  // answer lands or the ask gives up (~1.5s). A frame that never answers stands in
  // for a busy one.
  setCanvasFrame({ postMessage() {} });
  setHost({ selectedId: 'n2' }); // same nodes — only the selection moves, as in the app
  await settle(
    'the next element shown, its well a placeholder',
    () => ({ identity: panel.textContent.includes('div.card'), placeholder: panel.querySelector('.embed-editor_selector-chips.is-placeholder') !== null }),
    (state) => state.identity && state.placeholder,
  );
  check('the CSS Code disclosure stays open when the element changes', cssCodeToggle()?.getAttribute('aria-expanded') === 'true');
  check(
    'before the canvas answers the well holds a placeholder, not a stage',
    panelChips().length === 0 && panel.querySelector('.embed-editor_selector-chips.is-placeholder') !== null,
    `${panelChips().length} chips`,
  );
  check('the selected identity shows its class', panel.textContent.includes('div.card'));

  const codeText = () =>
    panel.querySelector('.embed-editor_css-code-editor .cm-content')?.textContent || panel.querySelector('.embed-editor_css-code-preview')?.textContent || '';
  await settle(
    'the well filled after the canvas gave up',
    () => ({ chips: panelChips().length, spinner: panelSpinner() !== null, editor: panel.querySelector('.embed-editor_css-code-editor .cm-editor') !== null }),
    (state) => state.chips === 2 && !state.spinner && state.editor,
  );
  check(
    'the well fills once the answer (or its absence) lands',
    panelChips().length === 2,
    panelChips()
      .map((chip) => chip.textContent)
      .join(','),
  );
  check('and stops spinning', panelSpinner() === null);
  check('the initially selected core class filters the CSS view', codeText().includes('.card {') && !codeText().includes('div {'), codeText());
  check('the initially selected core class opens an editable CSS box', panel.querySelector('.embed-editor_css-code-editor .cm-editor') !== null);
  panelChips()
    .find((chip) => chip.textContent === '.card')
    ?.click();
  await settle(
    'the .card chip deselected',
    () => chipPressed('.card'),
    (pressed) => pressed === 'false',
  );
  await settle('the code for every selector', codeText, (text) => text.includes('div {'));
  check('one click deselects the initially active core class', codeText().includes('.card {') && codeText().includes('div {'), codeText());
  panelChips()
    .find((chip) => chip.textContent === '.card')
    ?.click();
  await settle(
    'the .card chip picked',
    () => chipPressed('.card'),
    (pressed) => pressed === 'true',
  );
  const editorElement = await settle(
    'the editable CSS box for .card',
    () => panel.querySelector('.embed-editor_css-code-editor .cm-editor'),
    (element) => element !== null && !codeText().includes('div {'),
  );
  check('an individually selected selector has an editable CSS box', editorElement !== null);
  if (editorElement) {
    const editor = EditorView.findFromDOM(editorElement);
    const nextCss = '.card { color: blue }';
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: nextCss },
      selection: { anchor: nextCss.length },
    });
    // The write follows a typing debounce, and the style panel re-reads the rule after it: wait for both.
    await settle(
      'the edit written and the style panel refreshed',
      () => ({ written: writtenCss.includes('.card { color: blue }'), color: panel.querySelector('[data-prop="color"]')?.value }),
      (state) => state.written && state.color === 'blue',
    );
    check('typing in the CSS box automatically writes the selected rule', writtenCss.includes('.card { color: blue }'));
    const currentEditorElement = panel.querySelector('.embed-editor_css-code-editor .cm-editor');
    check(
      'autosave does not remount the editor or move its caret',
      currentEditorElement === editorElement && editor.state.selection.main.head === editor.state.doc.length,
      `same element: ${currentEditorElement === editorElement}; ` + `caret: ${editor.state.selection.main.head}; length: ${editor.state.doc.length}`,
    );
    check('the autosaving editor has no manual Save CSS button', !panel.textContent.includes('Save CSS'));
    check(
      'the style panel refreshes from the edited CSS',
      panel.querySelector('[data-prop="color"]')?.value === 'blue',
      panel.querySelector('[data-prop="color"]')?.value,
    );
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: '.card { color:' },
    });
    // An absence: no state says a write will never come, so run the typing debounce out instead.
    await settle(
      'the typing debounce to have run',
      () => pendingTimers.size,
      (count) => count === 0,
    );
    check('an invalid intermediate draft is not written or retried', styleWriteCount === 1, `${styleWriteCount} stylesheet writes`);
  }

  panelChips()
    .find((chip) => chip.textContent === '.card')
    ?.click();
  await settle('the code for every visible selector', codeText, (text) => text.includes('.card {') && text.includes('div {'));
  check('deselecting shows code for every currently visible selector', codeText().includes('.card {') && codeText().includes('div {'), codeText());
  panel.querySelector('.embed-editor_selector-filter input')?.click();
  await settle('the global code hidden', codeText, (text) => text.includes('.card {') && !text.includes('div {'));
  check('hiding global selectors also removes their code', codeText().includes('.card {') && !codeText().includes('div {'), codeText());

  // A just-created duplicate is absent from the cached tree and old canvas.
  // The parsed CSS should resolve against its fresh ancestry before either a
  // stylesheet read or the canvas query's timeout can finish.
  const clone = { ...NODES[1], id: `g${'a'.repeat(32)}` };
  setHost({ nodes: [...NODES, clone], selectedId: clone.id });
  await settle(
    'the duplicate selected',
    () => panel.textContent.includes('div.card'),
    (shown) => shown,
  );
  check('a fresh duplicate has its class in the identity immediately', panel.textContent.includes('div.card'));
  await settle(
    'the duplicate styled',
    () => panelChips().map((chip) => chip.textContent),
    (texts) => texts.includes('.card'),
  );
  check(
    'a fresh duplicate has its styled class once the canvas answers or gives up',
    panelChips().some((chip) => chip.textContent === '.card'),
    panelChips()
      .map((chip) => chip.textContent)
      .join(','),
  );

  if (failures.length) {
    console.error(`selector-well: ${failures.length} of ${checked} failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`selector-well: ${checked} passed  [well markup, cold open, late stylesheets, next element]`);
  // jsdom's timers keep the loop alive.
  process.exit(0);
})();
