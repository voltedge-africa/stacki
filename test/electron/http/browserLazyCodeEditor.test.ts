// Goal: the Style panel's code editor is not fetched with the project, and is there once something needs it: selecting
// the CSS code of an element whose style is written as code.
// Method: the built interface in this computer's Chromium on a fixture page with one such element (launchStacki),
// looked at through the page's own loaded scripts and the panel's editor. Skipped where no browser of the Chromium
// family is installed (failed instead under STACKI_REQUIRE_BROWSER=1).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { EDITOR_VIEWPORT, PROJECT_OPEN, editorPage, makeSite } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchStacki } from '../../helpers/stacki.ts';

const PAGE = `---
const width = 320;
---
<html lang="en">
  <head><meta charset="utf-8" /><title>Code style</title></head>
  <body>
    <p class="sized" style={\`max-width: \${width}px\`}>Sized by code</p>
  </body>
</html>
`;

const EDITORS = `document.querySelectorAll('.embed-editor_css-code-editor .cm-editor').length`;
const EDITOR_SCRIPTS = `performance.getEntriesByType('resource').filter((entry) => /CssCodeEditor/.test(entry.name)).length`;

test('the code editor is fetched when a style written as code is selected', async (context) => {
  const root = longTemporaryFolder('stacki-lazy-code-');
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = makeSite(root, { page: PAGE });
  const stacki = await launchStacki(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(stacki.page);
  await editor.until('the Navigator lists the page', PROJECT_OPEN);
  assert.equal(await stacki.page.evaluate(EDITOR_SCRIPTS), 0, 'no code editor came with the project');

  await stacki.page.click('button[aria-label="Expand all"]');
  await editor.until(
    'the paragraph has its row',
    `[...document.querySelectorAll('.structure-node .label')].some((label) => label.textContent.trim().startsWith('.sized'))`,
  );
  await stacki.page.evaluate(
    `([...document.querySelectorAll('.structure-node .label')].find((label) => label.textContent.trim().startsWith('.sized')).click(), true)`,
  );
  const inline = `[...document.querySelectorAll('[class*="embed-editor"] button')].find((button) => button.textContent.trim() === 'Inline styles')`;
  await editor.until('the panel offers the inline styles', `${inline} !== undefined`);
  await stacki.page.evaluate(`(${inline}.click(), true)`);
  await editor.until(
    'the CSS code section is the style attribute’s',
    `document.querySelector('.embed-editor_css-code-source')?.textContent === 'style attribute'`,
  );
  // The CSS Code section is open there, and its content is the attribute's.
  await editor.until('the panel shows the code in an editor', `${EDITORS} === 1`);
  await editor.until(
    'the editor shows the written value',
    `document.querySelector('.embed-editor_css-code-editor .cm-content').textContent.includes('max-width')`,
  );

  await stacki.close();
});
