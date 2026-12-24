// Goal: the services load where Electron does not exist (docs/plans/thin-client.md, step 2). They are handed
// a PlatformHost and must not reach for Electron themselves, or the headless server could not run them.
// Method: a plain Node child refuses every request for `electron` and `electron-updater`, then loads the built
// services module and everything it requires. It exits cleanly only when nothing asked; a module that does ask
// is named in the failure.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'vite-plus/test';

const LOAD_WITHOUT_ELECTRON = `
const Module = require('node:module');
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'electron' || request === 'electron-updater') {
    throw new Error('asked for ' + request + ' from ' + (parent && parent.filename));
  }
  return resolveFilename.call(this, request, parent, ...rest);
};
const services = require(process.argv[1]);
if (typeof services.createAppServices !== 'function') {
  throw new Error('createAppServices is not exported');
}
`;

test('the services and every module they load ask for nothing of Electron', () => {
  const entry = path.resolve('dist/electron/core/appServices.js');
  const child = spawnSync(process.execPath, ['-e', LOAD_WITHOUT_ELECTRON, entry], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  assert.equal(child.status, 0, child.stderr);
});
