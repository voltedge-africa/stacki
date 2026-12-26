// Goal: the packaged app ships with the Electron fuses it was checked with, and
// without the two that would break it.
// Method: read the fuse settings electron-builder applies (package.json
// build.electronFuses). The fuses themselves were verified on packaged builds;
// this holds the settings.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import * as fs from 'node:fs';
import { record } from '#dist/shared/core/boundary.js';

test('the packaged app loads only its own checked archive and takes no inspector arguments', () => {
  const build = record(record(JSON.parse(fs.readFileSync('package.json', 'utf8')))['build']);
  assert.deepEqual(build['electronFuses'], {
    // Webstudio's own binary is the Node that runs the AI adapters, content configs and app commands.
    runAsNode: true,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    // enableNodeOptionsEnvironmentVariable stays unset (on): turning it off also drops NODE_EXTRA_CA_CERTS, from
    // Webstudio and everything it starts, so an AI CLI behind a company's TLS proxy could no longer connect.
  });
});
