// Goal: in a browser's tab and in the desktop shell's page, an app is installed from a file, opened, replaced by a
// newer version and removed, and what it stored for this person stays through the update and goes with the removal.
// Method: launchWebstudio with a scripted file picker that answers two zips of one app, and this computer's Chromium.
// The install calls are the interface's own bridge methods; what they did is looked for in the Apps panel, in the
// running frame and on disk. Installing from GitHub or the marketplace needs those services, so their download,
// review and update are held below the browser (test/electron/project/appService.test.ts, appMarketplace.test.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { writeStoredZip } from '#dist/shared/properties/appBundle.js';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

function appZip(version: string): Uint8Array {
  const manifest = { manifestVersion: 1, id: 'heat-map', name: 'Heat map', version, entry: 'index.html', window: { mode: 'panel' } };
  const files = { 'webstudio-app.json': JSON.stringify(manifest), 'index.html': `<!doctype html><p>version ${version}</p>` };
  return writeStoredZip(Object.entries(files).map(([filePath, text]) => ({ path: filePath, bytes: new TextEncoder().encode(text) })));
}

test.for(['tab', 'shell'] as const)('in a %s an app is installed from a file, updated and removed', async (client, context) => {
  const root = longTemporaryFolder('webstudio-apps-life-');
  const site = makeSite(root);
  const zips = ['1.0.0', '2.0.0'].map((version) => {
    const file = path.join(root, `heat-map-${version}.zip`);
    fs.writeFileSync(file, appZip(version));
    return file;
  });
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    host: { pickerAnswers: zips.map((file) => [file]) },
    ...(client === 'shell' ? { client } : {}),
  });
  const { page, until } = editorPage(webstudio.page);
  const project = JSON.stringify(site);
  await until('the project is open', PROJECT_OPEN);

  const install = `(async () => {
    const staged = await window.avb.pickAppFile({ projectPath: ${project} });
    if (!staged.ok) { throw new Error(staged.message); }
    const committed = await window.avb.commitApp({ projectPath: ${project}, token: staged.value.token });
    if (!committed.ok) { throw new Error(committed.message); }
    return JSON.stringify({ version: committed.value.manifest.version, replaces: staged.value.replaces ?? '' });
  })()`;
  assert.equal(await page.evaluate(install), '{"version":"1.0.0","replaces":""}');
  const installed = path.join(site, '.webstudio', 'apps', 'heat-map', 'index.html');
  assert.match(fs.readFileSync(installed, 'utf8'), /version 1\.0\.0/);

  await page.evaluate(
    `([...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Apps')).click(), true)`,
  );
  await until('the app is listed', `document.querySelector('.apps-row-select') !== null`);
  await page.evaluate(`(document.querySelector('.apps-row-select').click(), true)`);
  await until('the app is open', `document.querySelector('iframe[title="Heat map"]') !== null`);

  const stored = { projectPath: site, id: 'heat-map', key: 'pins', scope: 'local' };
  await page.evaluate(`window.avb.appStorageSet(${JSON.stringify({ ...stored, value: 'kept', writer: 'suite' })})`);
  const read = `window.avb.appStorageGet(${JSON.stringify(stored)}).then((answer) => JSON.stringify(answer))`;

  assert.equal(await page.evaluate(install), '{"version":"2.0.0","replaces":"1.0.0"}');
  assert.match(fs.readFileSync(installed, 'utf8'), /version 2\.0\.0/);
  assert.match(String(await page.evaluate(read)), /"kept"/, 'an update keeps what the app stored');

  const removed = await page.evaluate(`window.avb.uninstallApp({ projectPath: ${project}, id: 'heat-map' }).then((answer) => answer.ok)`);
  assert.equal(removed, true);
  assert.ok(!fs.existsSync(path.dirname(installed)), 'its folder is gone');
  await until('it is gone from the panel', `document.querySelector('.apps-row-select') === null`);
  assert.ok(!String(await page.evaluate(read)).includes('kept'), 'and its stored values with it');
  await webstudio.close();
});
