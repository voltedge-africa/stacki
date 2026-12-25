// Goal: validate Desktop editing through its real save and preview pipeline.
// Method: type into the inspector, reorder navigator rows, duplicate/delete, and
// undo, checking the rendered DOM and authored file, in the built server and a
// headless browser over a disposable project (desktopFixture.ts).
//
//   npx tsx test/desktopEdits.browser.ts
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { waitFor } from '../../test/helpers/waitFor.mts';
import { startDesktopFixture } from './desktopFixture';
import { measureTextInput } from './editLatencyProbe';

const fixture = await startDesktopFixture(
  `---
import Card from '../components/Card.astro';
---
<main><h1>Hello <strong>nested</strong> world</h1><p>Second element</p>
<Card variant="plain"><strong>Keep the slot</strong></Card></main>`,
  `---
interface Props { variant?: 'plain' | 'accent' | 'list' }
const { variant = 'plain' } = Astro.props;
---
<section class={variant}>{variant === 'list' ? <ul><li>New child</li></ul> :
<div>Plain child</div>}<slot /></section>
<style>.accent { color: rgb(120, 30, 90); }</style>`,
);
try {
  const page = fixture.page;
  page.setDefaultTimeout(20_000);
  await page.frameLocator('iframe').locator('main > h1').waitFor();
  await checkText(page);
  await checkStructure(page);
  await checkInsertion(page);
  await checkVariants(page);
  const source = await readFile(path.join(fixture.project, 'src/pages/index.astro'), 'utf8');
  assert.match(source, /Hello <strong>nested<\/strong> world typed/);
  assert.equal(source.match(/<p>/g)?.length, 1);
  console.log('Desktop typing, reorder, duplicate, delete, insertion, variants and undo passed.');
} finally {
  await fixture.stop();
}

async function checkText(page: Page) {
  await select(page, 'h1');
  // The inspector's tab, not the top bar's Settings button.
  await page.locator('.right-tabs').getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('.node-outline.sel').filter({ hasText: 'h1' }).waitFor();
  const input = page.locator('.rich-content');
  await input.click();
  await input.press('ControlOrMeta+End');
  const preview = page.frames().find((candidate) => candidate.parentFrame());
  assert.ok(preview, 'Desktop has an attached preview');
  const timing = await measureTextInput(page, preview, input, {
    selector: 'main > h1',
    text: ' typed',
    expected: 'Hello nested world typed',
  });
  const frame = page.frameLocator('iframe');
  await frame.getByRole('heading', { name: 'Hello nested world typed', exact: true }).waitFor();
  assert.equal(await frame.locator('main > h1 strong').innerText(), 'nested');
  await page.locator('.node-outline.sel').filter({ hasText: 'h1' }).waitFor();
  console.log(JSON.stringify({ operation: 'desktop-type', ...timing }));
}

async function checkStructure(page: Page) {
  await select(page, 'p');
  const row = page.locator('.structure-node').filter({ has: page.locator('.label', { hasText: /^p$/ }) });
  const gap = page.locator('.nav-gap[data-drop-parent="n0"][data-drop-index="0"]');
  const source = await row.boundingBox();
  const target = await gap.boundingBox();
  assert.ok(source);
  assert.ok(target);
  const frame = page.frameLocator('iframe');
  const savedRender = await watchSavedRender(page);
  const started = performance.now();
  await page.mouse.move(source.x + 5, source.y + 5);
  await page.mouse.down();
  await page.mouse.move(target.x + 5, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await frame.locator('main > p:first-child').waitFor();
  console.log(
    JSON.stringify({
      operation: 'desktop-reorder',
      actionToObservedMs: performance.now() - started,
    }),
  );
  await savedRender('the reorder');
  await page.keyboard.press('ControlOrMeta+z');
  await frame.locator('main > h1:first-child').waitFor();
  await select(page, 'p');
  await page.keyboard.press('ControlOrMeta+d');
  await frame.locator('main > p').nth(1).waitFor();
  await page.keyboard.press('Delete');
  await frame.locator('main > p').nth(1).waitFor({ state: 'detached' });
}

// The canvas shows a move or a picked variant before anything is written, so what it shows is not
// the edit's record. An undo pressed while the save is still on its way can leave the canvas or the
// inspector on the edited state, so each step that undoes waits first for a rendering of the saved
// source: every write gives the rendered page a new source stamp.
async function watchSavedRender(page: Page) {
  const stamped = page.frameLocator('iframe').locator('[data-avb-d]').first();
  const before = await stamped.getAttribute('data-avb-d');
  assert.ok(before, 'The rendered component names the source it was rendered from');
  return async (edit: string) => {
    await waitFor({
      what: `${edit} to be rendered from its saved source`,
      read: () => stamped.getAttribute('data-avb-d'),
      until: (stamp) => stamp !== null && stamp !== before,
      // As long as the page's own waits here: a render takes seconds on a busy computer.
      pollCountMax: 400,
      pollIntervalMs: 50,
    });
  };
}

async function select(page: Page, name: string) {
  await page
    .locator('.structure-node')
    .filter({
      has: page.locator('.label', { hasText: new RegExp(`^${name}$`) }),
    })
    .click();
}

async function checkInsertion(page: Page) {
  await select(page, 'h1');
  await page.keyboard.press('ControlOrMeta+e');
  const palette = page.locator('.insert-palette');
  await palette.getByRole('tab', { name: 'Elements', exact: true }).click();
  await palette.getByPlaceholder(/^Search components, elements/).fill('mark');
  const savedRender = await watchSavedRender(page);
  await palette.getByPlaceholder(/^Search components, elements/).press('Enter');
  await palette.waitFor({ state: 'detached' });
  await page.frameLocator('iframe').locator('main mark').waitFor({ state: 'attached' });
  await savedRender('the insertion');
  await page.keyboard.press('ControlOrMeta+z');
  await page.frameLocator('iframe').locator('main mark').waitFor({ state: 'detached' });
}

async function checkVariants(page: Page) {
  await select(page, 'Card');
  // The inspector's tab, not the top bar's Settings button.
  await page.locator('.right-tabs').getByRole('button', { name: 'Settings', exact: true }).click();
  const frame = page.frameLocator('iframe');
  for (const variant of ['accent', 'list']) {
    await page.getByRole('button', { name: 'plain', exact: true }).click();
    const savedRender = await watchSavedRender(page);
    await page
      .locator('.dd-option')
      .filter({ hasText: new RegExp(`^${variant}$`) })
      .click();
    await frame.locator(`section.${variant}`).waitFor();
    assert.equal(await frame.locator('section strong').innerText(), 'Keep the slot');
    assert.equal(await frame.locator('section ul').count(), variant === 'list' ? 1 : 0);
    assert.equal(await frame.locator('section > div').count(), variant === 'list' ? 0 : 1);
    await savedRender(`the ${variant} variant`);
    const restoredRender = await watchSavedRender(page);
    await page.keyboard.press('ControlOrMeta+z');
    await frame.locator('section.plain > div').waitFor();
    await restoredRender(`the undo of the ${variant} variant`);
    assert.equal(await frame.locator('section ul').count(), 0);
  }
}
