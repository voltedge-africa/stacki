// Goal: the sheet link source looks right in real Chromium under the app's stylesheets, and leaves screenshots for a
// person: the Add source step (empty, with the link's tooltip shown; then a sheet's preview), Review changes as
// highlighted code, and a read-only table whose sheet failed to update (the quiet "Not updated" tag with its tooltip
// shown, Refresh tinted, its tooltip naming the last fetch) and the sheet's menu open. The tag and the link's kind are
// fills, never borders; the step's scroll box keeps a stable scrollbar gutter; nothing is appended as a paragraph.
// Method: the host's answers are made first, in this process, by the real sheet source service fetching from a local
// HTTPS stand-in for Google through safeFetch's test seams (no network); the page's `window.avb` replays them through
// the wire codec. The real components are bundled for the browser with their own stylesheets and mounted in one
// headless Chromium page (mountInBrowser, test/helpers/webstudio.ts), driven with real mouse events and script; boxes and
// styles are read once each state is drawn and settled, and the page must end without an error. Screenshots go to
// WEBSTUDIO_SHEET_SOURCE_SHOTS when it names a folder. Skipped where no Chromium-family browser is installed (failed
// instead under WEBSTUDIO_REQUIRE_BROWSER=1).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { sheetSourceService } from '#dist/electron/content/sources/sheet/sheetSourceService.js';
import { scratchFolder, sheetFetch, startSheetServer } from '../../helpers/sheetServer.ts';
import { mountInBrowser, type BrowserPage } from '../../helpers/webstudio.ts';
import { FRAMES_DRAWN_EXPRESSION, MOTION_SETTLED_EXPRESSION } from '../../helpers/waitFor.mts';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const SHARE_LINK = `https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing#gid=0`;
const ROWS = [
  'slug,City,Address,Phone,Open on Sunday',
  'london,London,"12 Market St, Soho",+44 20 7946 0000,yes',
  'paris,Paris,4 Rue de Rivoli,,no',
  'berlin,Berlin,Torstraße 1,+49 30 000000,yes',
  'rome,Rome,"Via del Corso, 7",,no',
  '',
].join('\n');

const STYLES = ['src/features/style/tokens.css', 'src/app/styles.css'];

// The read-only table's header shows the listing's facts (webRefresh.ts on the host), handed to the component as props.
const ENTRY = (web: string) => `
import { createRoot } from 'react-dom/client';
import ${JSON.stringify(path.resolve('src/features/cms/sources/addSource/registeredSteps'))};
import { AddSourceDialog } from ${JSON.stringify(path.resolve('src/features/cms/sources/addSource/AddSourceDialog'))};
import { readOnlyTable } from ${JSON.stringify(path.resolve('test/helpers/readOnlyTableHost.tsx'))};

const web = ${web};
const root = createRoot(document.getElementById('root'));
if (location.hash === '#table') {
  const access = {
    kind: 'read',
    reason: 'These rows come from the web. Change them where they live.',
    errored: false,
    refresh: { projectPath: '/project', collection: 'locations', kind: 'sheet-link', web },
  };
  root.render(<div className="cms-view" style={{ width: 900, height: 360, display: 'flex', flexDirection: 'column' }}>{readOnlyTable(access, { calls: [] })}</div>);
} else {
  root.render(<AddSourceDialog projectPath="/project" kind="sheet-link" onOpenFile={undefined} onAdded={() => undefined} onClose={() => undefined} />);
}
`;

const TIP_SHOWN = "document.querySelector('.rail-tooltip') !== null && document.querySelector('.rail-tooltip').getBoundingClientRect().width > 0";

/** Waits until `expression` holds and the motion it started has settled. */
async function drawn(page: BrowserPage, what: string, expression: string): Promise<void> {
  await page.waitUntil(what, expression);
  await page.waitUntil(`${what}, settled`, MOTION_SETTLED_EXPRESSION);
}

test('the sheet link step, its review and a stale sheet table, in Chromium', async (context) => {
  const server = await startSheetServer(context, (request, response) => {
    if (String(request.headers.host ?? '') === 'docs.google.com') {
      response.writeHead(307, { location: 'https://doc-0s-sheets.googleusercontent.com/export/abc?format=csv' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/csv' });
    response.end(ROWS);
  });
  // The answers, from the real service over a throwaway project (a stand-in astro package, no Astro run).
  const projectPath = scratchFolder(context, 'webstudio-sheet-shots-');
  fs.mkdirSync(path.join(projectPath, 'node_modules/astro'), { recursive: true });
  fs.writeFileSync(path.join(projectPath, 'node_modules/astro/package.json'), JSON.stringify({ name: 'astro', version: '7.4.13' }));
  fs.mkdirSync(path.join(projectPath, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(projectPath, 'src/content.config.ts'),
    "import { defineCollection } from 'astro:content';\nimport { glob } from 'astro/loaders';\nimport { z } from 'astro/zod';\n\nconst posts = defineCollection({\n\tloader: glob({ base: './src/content/posts', pattern: '**/*.md' }),\n\tschema: z.object({ title: z.string() }),\n});\n\nexport const collections = { posts };\n",
  );
  const service = sheetSourceService(projectPath, {
    collections: async () => [{ name: 'posts', loader: { kind: 'glob' } }],
    fetcher: sheetFetch(server.port),
    refreshDevServer: undefined,
    now: Date.now,
  });
  const preview = await service.preview({ link: SHARE_LINK, fetch: 'again', delimiter: 'detect', header: 'first-row' });
  assert.ok(preview.preview.kind === 'table');
  const spec = {
    collection: 'locations',
    link: SHARE_LINK,
    delimiter: preview.preview.delimiter,
    header: preview.preview.header,
    idColumn: 'slug',
    fields: preview.preview.columns.map((column) => ({ column: column.name, type: column.guess })),
    snapshot: 'save',
  } as const;
  const plan = await service.plan({ kind: 'add-sheet', spec });
  const answers = {
    start: { support: { kind: 'supported' }, rowOrder: false, config: { kind: 'ready', path: 'src/content.config.ts' }, files: [] },
    preview,
    plan,
    // The listing's facts for the table header (webRefresh.ts on the host): last fetched 2 hours ago, failed since.
    web: { url: preview.link.exportUrl, fetchedAtMs: Date.now() - 2 * 60 * 60_000, stale: true },
    status: {
      link: preview.link,
      fetchedAtMs: Date.now() - 2 * 60 * 60_000,
      failedAtMs: Date.now() - 60_000,
      refresh: 'here',
      snapshot: 'src/data/locations.snapshot.csv',
    },
  };

  const entryFolder = scratchFolder(context, 'webstudio-sheet-entry-');
  const entry = path.join(entryFolder, 'entry.tsx');
  fs.writeFileSync(entry, ENTRY(JSON.stringify(answers.web)));
  const mounted = await mountInBrowser(context, {
    entry,
    styles: STYLES,
    viewport: { width: 900, height: 760 },
    avbReplay: [
      { method: 'contentRemoteRead', input: { request: { operation: 'sourceStart' } }, value: { ok: true, value: answers.start } },
      { method: 'contentRemoteRead', input: { request: { operation: 'sourcePlan' } }, value: { ok: true, value: answers.plan } },
      {
        method: 'contentRemoteRead',
        input: { request: { operation: 'sheetRead', request: { kind: 'preview' } } },
        value: { ok: true, value: answers.preview },
      },
      { method: 'contentRemoteRead', input: { request: { operation: 'sheetRead' } }, value: { ok: true, value: answers.status } },
      { method: 'contentRemoteRead', value: { ok: false, message: 'Not in this test.' } },
      { method: 'contentRemoteEdit', value: { ok: false, message: 'Not in this test.' } },
      { method: 'openExternal', value: { ok: true } },
    ],
  });
  const { page } = mounted;
  const shotFolder = process.env['WEBSTUDIO_SHEET_SOURCE_SHOTS'];
  const shots: string[] = [];
  const shot = async (name: string): Promise<void> => {
    if (shotFolder !== undefined && shotFolder !== '') {
      // Two frames, so the picture holds what was just drawn and not the frame before it.
      await page.evaluate(FRAMES_DRAWN_EXPRESSION);
      const file = path.join(shotFolder, `${name}.png`);
      await mounted.screenshot(file);
      shots.push(file);
    }
  };
  const result: Record<string, unknown> = {};
  await mounted.load('step');
  await drawn(page, 'the empty step', "document.querySelector('.sheet-link-field input') !== null");
  await page.hover('.sheet-link-field .settings-info');
  await drawn(page, 'the link tooltip', TIP_SHOWN);
  result['linkTip'] = await page.evaluate("document.querySelector('.rail-tooltip').textContent");
  await shot('sheet-step-link-tooltip');
  await page.mouseMove(5, 700);
  await page.evaluate(`(() => {
    const input = document.querySelector('.sheet-link-field input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(SHARE_LINK)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await drawn(page, 'the Load button', "[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Load' && !b.disabled)");
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Load').click()");
  await drawn(page, 'the preview', "document.querySelectorAll('.csv-preview tbody tr').length === 4");
  await page.evaluate(`(() => {
    const input = document.querySelector('.sheet-step label.csv-field input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'locations');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await drawn(page, 'the review button', "[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Review changes' && !b.disabled)");
  result['step'] = await page.evaluate(`(() => {
    const kind = getComputedStyle(document.querySelector('.sheet-link-kind'));
    const body = getComputedStyle(document.querySelector('.add-source-body'));
    const primary = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Review changes');
    return {
      kindText: document.querySelector('.sheet-link-kind').textContent,
      kindBorder: kind.borderTopWidth + ' ' + kind.borderTopStyle, kindBackground: kind.backgroundColor,
      gutter: body.scrollbarGutter,
      paragraphs: document.querySelectorAll('.add-source-dialog p').length,
      snapshotOn: document.querySelector('.sheet-step .source-switch-row [role="switch"]').getAttribute('aria-checked'),
      // The saved-copy row stays a flex row in the dialog: its label never sits against the switch.
      snapshotGap: (() => {
        const row = document.querySelector('.sheet-step .source-switch-row');
        const label = row.querySelector('.ui-switch-row-label').getBoundingClientRect();
        const knob = row.querySelector('[role="switch"]').getBoundingClientRect();
        return { gap: Math.round(knob.left - label.right), display: getComputedStyle(row).display, rowWidth: Math.round(row.getBoundingClientRect().width) };
      })(),
      primaryBackground: getComputedStyle(primary).backgroundColor,
      native: document.querySelectorAll('.add-source-dialog select').length,
    };
  })()`);
  await shot('sheet-step-preview');
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Review changes').click()");
  await drawn(page, 'the review', "document.querySelectorAll('.add-source-file').length === 4");
  result['review'] = await page.evaluate("[...document.querySelectorAll('.add-source-file')].map((s) => s.getAttribute('aria-label'))");
  await shot('sheet-review');

  await mounted.load('table');
  await drawn(
    page,
    'the stale table',
    "document.querySelector('.cms-web-stale-tag') !== null && document.querySelector('.cms-source-refresh.is-stale') !== null",
  );
  await page.hover('.cms-web-stale-tag');
  await drawn(page, 'the stale tooltip', TIP_SHOWN);
  result['table'] = await page.evaluate(`(() => {
    const tag = getComputedStyle(document.querySelector('.cms-web-stale-tag'));
    const refresh = document.querySelector('.cms-source-refresh.is-stale');
    return {
      tagText: document.querySelector('.cms-web-stale-tag').firstChild.textContent,
      tagBorder: tag.borderTopWidth + ' ' + tag.borderTopStyle, tagBackground: tag.backgroundColor,
      tip: document.querySelector('.rail-tooltip').textContent,
      refreshTitle: (refresh.dataset.tooltip || ''), refreshWidth: refresh.getBoundingClientRect().width,
      paragraphs: document.querySelectorAll('.cms-table-view p').length,
    };
  })()`);
  await shot('sheet-table-stale');
  await page.mouseMove(5, 700);
  await page.evaluate(`document.querySelector('button[aria-label="Source options"]').click()`);
  await drawn(page, 'the sheet menu', `document.querySelectorAll('[role="menuitem"]').length === 3`);
  result['menu'] = await page.evaluate(`[...document.querySelectorAll('[role="menuitem"] .menu-label')].map((l) => l.textContent)`);
  await shot('sheet-table-menu');
  result['shots'] = shots;
  await mounted.close();
  const look = (name: string): Record<string, unknown> => {
    const value: unknown = Reflect.get(Object(result), name);
    return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};
  };
  const step = look('step');
  assert.match(String(Reflect.get(Object(result), 'linkTip')), /Anyone with the link can view/, 'the link explains itself in a tooltip');
  assert.ok(String(step['kindText']).startsWith('Google SheetTab 0'));
  assert.ok(String(step['kindBorder']).startsWith('0px'), 'the link kind is a fill, never a border');
  assert.doesNotMatch(String(step['kindBackground']), /rgba\(0, 0, 0, 0\)/);
  assert.match(String(step['gutter']), /stable/);
  assert.equal(step['paragraphs'], 0, 'nothing is appended as a paragraph');
  assert.equal(step['snapshotOn'], 'true');
  const gap: unknown = step['snapshotGap'];
  assert.equal(Reflect.get(Object(gap), 'display'), 'flex', 'the dialog’s label rule does not collapse the switch row');
  assert.ok(Number(Reflect.get(Object(gap), 'gap')) >= 8, `the label keeps its distance from the switch: ${JSON.stringify(gap)}`);
  assert.equal(step['native'], 0, 'no native select');
  assert.deepEqual(Reflect.get(Object(result), 'review'), [
    'src/content.config.ts',
    'src/loaders/table-file.ts',
    'src/loaders/sheet-link.ts',
    'src/data/locations.snapshot.csv',
  ]);
  const table = look('table');
  assert.equal(table['tagText'], 'Not updated');
  assert.ok(String(table['tagBorder']).startsWith('0px'), 'the stale tag is a fill, never a border');
  assert.match(String(table['tip']), /^Couldn’t update\. Showing data from 2 (h|hours) ago\.$/);
  assert.match(String(table['refreshTitle']), /^Couldn’t update\. Showing data from 2 (h|hours) ago\.$/);
  assert.equal(Math.round(Number(table['refreshWidth'])), 28);
  assert.equal(table['paragraphs'], 0);
  assert.deepEqual(Reflect.get(Object(result), 'menu'), ['Open in Google Sheets', 'Replace link…', 'Remove source…']);
  for (const shot of [Reflect.get(Object(result), 'shots')].flat()) {
    console.log(`screenshot ${String(shot)}`);
  }
});
