// Goal: a frame reports a person's use of it and nothing a site's own script does, so that a carousel on a timer
// cannot keep a resting editor awake (openspec resource-budget 4.6).
// Method: the frame module, bundled through the renderer's bundler (test/helpers/rendererModule.ts), over a window and
// a clock of the suite's making. A script cannot make an event the browser trusts, so the events are stand-ins that
// say whether it did.
import assert from 'node:assert/strict';
import { onTestFinished, test, vi } from 'vite-plus/test';
import type * as FrameActivityModule from '../../../electron/preload/frameActivity.ts';
import { PAGE_ACTIVITY_REPORT_MS } from '../../../shared/properties/pageActivity.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isFrameActivity(value: unknown): value is typeof FrameActivityModule {
  return typeof value === 'object' && value !== null && 'reportPageActivity' in value;
}
const loaded = loadRenderer('electron/preload/frameActivity.ts');
assert.ok(isFrameActivity(loaded), 'frameActivity exports what this test calls');
const { reportPageActivity } = loaded;

test('only what the browser trusts is reported as use', () => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const listeners = new Map<string, (event: { readonly isTrusted: boolean }) => void>();
  let reports = 0;
  let nowMs = 0;
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: { readonly isTrusted: boolean }) => void) => listeners.set(type, listener),
    parent: {
      postMessage: () => {
        reports += 1;
      },
    },
  });
  vi.stubGlobal('performance', { now: () => nowMs });
  reportPageActivity();

  for (const listener of listeners.values()) {
    nowMs += PAGE_ACTIVITY_REPORT_MS;
    listener({ isTrusted: false });
  }
  assert.equal(reports, 0, 'a script’s own events are nobody using the page');
  assert.equal(listeners.has('focus'), false, 'a script’s focus() would be trusted');

  nowMs += PAGE_ACTIVITY_REPORT_MS;
  listeners.get('pointerdown')?.({ isTrusted: true });
  assert.equal(reports, 1);
});
