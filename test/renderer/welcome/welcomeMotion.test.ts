// Goal: the start screen's moving backdrop is Chromium's alone: every engine built on it is recognised, and the system
// webview on Linux and macOS, Safari and Firefox are not, so they get the gradient and never open a WebGL context.
// Method: the pure check, bundled through the renderer's bundler, on user agents as each engine sends them.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as MotionModule from '../../../src/features/welcome/welcomeMotion.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

const loaded = loadRenderer('src/features/welcome/welcomeMotion.ts');
const isMotion = (value: unknown): value is typeof MotionModule => typeof value === 'object' && value !== null && 'isChromiumEngine' in value;
assert.ok(isMotion(loaded));
const { isChromiumEngine } = loaded;

const KHTML = 'AppleWebKit/537.36 (KHTML, like Gecko)';

test('Chromium engines may move', () => {
  assert.ok(isChromiumEngine(`Mozilla/5.0 (X11; Linux x86_64) ${KHTML} Chrome/144.0.0.0 Safari/537.36`));
  assert.ok(isChromiumEngine(`Mozilla/5.0 (X11; Linux x86_64) ${KHTML} webstudio/1.4.34 Chrome/144.0.0.0 Electron/44.0.0 Safari/537.36`));
  assert.ok(isChromiumEngine(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KHTML} Chrome/144.0.0.0 Safari/537.36 Edg/144.0.0.0`));
});

test('WebKit and Firefox get the gradient', () => {
  assert.equal(isChromiumEngine('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'), false);
  assert.equal(isChromiumEngine('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'), false);
  assert.equal(isChromiumEngine('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'), false);
  assert.equal(isChromiumEngine(''), false);
});
