// Goal: the handler modules reach electron only through the host. The headless
// server (electron/serve.ts) and the services' suites (test/helpers/serverHarness.ts)
// run them with no electron at all, where the electron package exports the path of
// its binary: a handler module that imported `shell` or `dialog` would hold
// undefined there, and in the app it would skip what main.ts decides about the
// window. So electron's values come in through the host
// (electron/handlers/mainHost.ts), and these modules import electron for its
// types alone. Electron-only: test/README.md, "Electron-only suites".
// Method: read every module in electron/handlers and the auto-update module,
// and require each import of electron or electron-updater to be `import type`.
// One known-bad line is checked too, so the pattern cannot pass vacuously.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vite-plus/test';

const HANDLERS = path.resolve('electron/handlers');
// A bound on the listing, not a budget on the folder: the handler modules may grow as features
// need them (56 when this was raised from 100). Ten times the folder or more; never pinned to its size.
const MODULES_MAX = 5_000;
const ELECTRON_VALUE_IMPORT = /^import(?!\s+type\b)[^;]*from\s+'electron(?:-updater)?';/gm;

function hostedModules(): readonly string[] {
  const names = fs.readdirSync(HANDLERS).filter((name) => name.endsWith('.ts'));
  assert.ok(names.length > 0, 'electron/handlers holds the handler modules');
  assert.ok(names.length < MODULES_MAX, 'the electron/handlers listing stays within its scan bound');
  return [...names.map((name) => path.join('electron/handlers', name)), 'electron/app/autoUpdate.ts'];
}

test('the pattern finds a value import and passes a type import', () => {
  assert.equal("import { shell } from 'electron';".match(ELECTRON_VALUE_IMPORT)?.length, 1);
  assert.deepEqual("import type { Shell } from 'electron';".match(ELECTRON_VALUE_IMPORT) ?? [], []);
});

test('handler modules import electron for its types alone', () => {
  for (const file of hostedModules()) {
    const text = fs.readFileSync(file, 'utf8');
    assert.deepEqual(text.match(ELECTRON_VALUE_IMPORT) ?? [], [], `${file} imports electron`);
  }
});
