// Goal: the window opens where it was, and never where nobody can reach it.
// Method: the pure rules over made-up screens, and the file in a temporary folder, damaged ones included.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { FIRST_WINDOW_STATE, fitBounds, readWindowState, writeWindowState } from '../../../desktop/bridge/windowState.ts';

const MAIN = { x: 0, y: 0, width: 1920, height: 1080 };
const LEFT = { x: -2560, y: -200, width: 2560, height: 1440 };

test('a window that can be reached stays exactly where it is', () => {
  const bounds = { x: 100, y: 80, width: 1200, height: 800 };
  assert.deepEqual(fitBounds(bounds, [MAIN]), bounds);
  const onLeft = { x: -2000, y: -100, width: 1200, height: 800 };
  assert.deepEqual(fitBounds(onLeft, [MAIN, LEFT]), onLeft);
});

test('a window half off its screen is moved onto it', () => {
  assert.deepEqual(fitBounds({ x: 1500, y: 700, width: 1200, height: 800 }, [MAIN]), { x: 720, y: 280, width: 1200, height: 800 });
  assert.deepEqual(fitBounds({ x: -300, y: -60, width: 1200, height: 800 }, [MAIN]), { x: 0, y: 0, width: 1200, height: 800 });
});

test('a window on a screen that is gone is centered on the main one', () => {
  assert.deepEqual(fitBounds({ x: -2000, y: -100, width: 1200, height: 800 }, [MAIN]), { x: 360, y: 140, width: 1200, height: 800 });
  // Its last pixels on the main screen are not enough to take hold of.
  assert.deepEqual(fitBounds({ x: 1900, y: 100, width: 1200, height: 800 }, [MAIN]), { x: 360, y: 140, width: 1200, height: 800 });
});

test('a window is no larger than its screen and no smaller than its minimum', () => {
  assert.deepEqual(fitBounds({ x: 0, y: 0, width: 5000, height: 3000 }, [MAIN]), MAIN);
  assert.deepEqual(fitBounds({ x: 10, y: 10, width: 50, height: 50 }, [{ x: 0, y: 0, width: 800, height: 600 }]), { x: 0, y: 0, width: 1024, height: 640 });
});

test('with no screens known the window manager chooses', () => {
  assert.equal(fitBounds({ x: 0, y: 0, width: 1200, height: 800 }, []), undefined);
});

test('the file holds the state, and a damaged one means the first window', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-window-'));
  onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  assert.deepEqual(readWindowState(folder), FIRST_WINDOW_STATE);
  const state = { bounds: { x: 1, y: 2, width: 1100, height: 700 }, maximized: false };
  writeWindowState(folder, state);
  assert.deepEqual(readWindowState(folder), state);
  const [file] = fs.readdirSync(folder);
  fs.writeFileSync(path.join(folder, String(file)), '{"bounds":');
  assert.deepEqual(readWindowState(folder), FIRST_WINDOW_STATE);
  fs.writeFileSync(path.join(folder, String(file)), '{"bounds":{"x":1,"y":2,"width":0,"height":"7"},"maximized":true}');
  assert.deepEqual(readWindowState(folder), { bounds: undefined, maximized: true });
});
