// Goal: the preview pins into flow every fixed or sticky element of a component, however its position was written,
// although it asks only the elements a style rule or an inline style positions for their computed style (asking all of
// them grew the webview by a megabyte per preview).
// Method: the generated page's own script, in this computer's Chromium, over a stage whose elements are positioned in
// each way a sheet can do it.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { renderComponentPreviewPage } from '#dist/electron/previewServer/componentPreview.js';
import { openBrowserPage } from '../../helpers/browserPage.ts';

const PINNED = ['plain', 'media', 'nested', 'descendant', 'inline', 'variable', 'popover'] as const;

const STAGE = `<style>
  .plain { position: fixed; }
  @media (min-width: 1px) { @supports (display: block) { .media { position: sticky; } } }
  .outer { & .nested { position: fixed; } .descendant { position: fixed; } }
  .variable { --at: fixed; position: var(--at); }
  .parent { position: fixed; } .inherited { position: inherit; }
  .untouched { position: absolute; }
  .before::before { content: 'x'; position: fixed; }
</style>
<div id="avb-stage">
  <div class="plain">a</div><div class="media">b</div><div class="outer"><p class="nested">c</p><p class="descendant">d</p></div>
  <div style="position: fixed" class="inline">e</div><div class="variable">f</div>
  <div class="parent"><div class="inherited">g</div></div><div class="popover" popover>h</div>
  <div class="untouched before">i</div>
</div>
<div id="avb-empty"></div>`;

test('every fixed or sticky element of the stage is pinned, and no other is touched', async (context) => {
  const source = renderComponentPreviewPage();
  const start = source.lastIndexOf('<script is:inline>');
  const script = source.slice(start + '<script is:inline>'.length, source.indexOf('</script>', start));
  const visit = await openBrowserPage(context, { viewport: { width: 800, height: 600 } });
  await visit.page.load(`data:text/html,${encodeURIComponent(`<!doctype html><body>${STAGE}<script>${script}</script></body>`)}`);
  const styled = await visit.page.evaluate(
    `Object.fromEntries([...document.querySelectorAll('#avb-stage [class]')].map((element) => [element.classList[0], element.style.position]))`,
  );
  assert.ok(typeof styled === 'object' && styled !== null);
  for (const name of PINNED) {
    assert.equal(Reflect.get(styled, name), 'relative', `${name} is pinned`);
  }
  assert.equal(Reflect.get(styled, 'untouched'), '', 'an element nothing would move is left as it is');
  // `inherit` follows its parent, pinned before it is asked.
  const fixed = await visit.page.evaluate(
    `[...document.querySelectorAll('#avb-stage *')].filter((element) => ['fixed', 'sticky'].includes(getComputedStyle(element).position)).length`,
  );
  assert.equal(fixed, 0, 'nothing is left out of flow');
  await visit.close();
});
