// Goal: the canvas is let go only where that saves memory: not in a WebKit webview, which keeps what a released page
// held (measured: resting with the page let go was larger than with it kept).
// Method: the module, bundled through the renderer's bundler (test/helpers/rendererModule.ts), over user agents as the
// engines send them.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as EngineMemoryModule from '../../../src/lib/engineMemory.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isEngineMemory(value: unknown): value is typeof EngineMemoryModule {
  return typeof value === 'object' && value !== null && 'releasedFramesGiveMemoryBack' in value;
}
const loaded = loadRenderer('src/lib/engineMemory.ts');
assert.ok(isEngineMemory(loaded), 'engineMemory exports what this test calls');
const { releasedFramesGiveMemoryBack } = loaded;

test('WebKit keeps a released page’s memory; Chromium and Firefox give it back', () => {
  assert.equal(releasedFramesGiveMemoryBack('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'), false);
  assert.equal(releasedFramesGiveMemoryBack('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'), true);
  assert.equal(releasedFramesGiveMemoryBack('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0 Safari/537.36'), true);
  assert.equal(releasedFramesGiveMemoryBack('Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0'), true);
});
