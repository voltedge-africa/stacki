// Goal: Studio's side panels resize exactly as Desktop's do, because they use Desktop's
// shared resize hook rather than a copy or a fixed CSS width.
// Methodology: drive the shared drag arithmetic with valid deltas and with deltas that push
// past each bound, for both edges. The full pointer, keyboard and storage gesture is covered
// against the same file by the Desktop suite `test/renderer/app/resizablePanel.test.js`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_WIDTH_PX_MAX, PANEL_WIDTH_PX_MIN, dragPanelWidth } from '../vendor/stacki/src/app/shell/ResizablePanel';

test('Dragging a handle changes the width and stops at each bound', () => {
  assert.deepEqual(PANEL_WIDTH_PX_MIN, { left: 260, code: 360, right: 322 });
  assert.equal(PANEL_WIDTH_PX_MAX, 600);
  // The left edge grows when dragged right.
  assert.equal(dragPanelWidth('left', 260, 150), 410);
  assert.equal(dragPanelWidth('left', 410, -40.4), 370);
  assert.equal(dragPanelWidth('left', 260, 5000), 600);
  assert.equal(dragPanelWidth('left', 300, -5000), 260);
  assert.equal(dragPanelWidth('code', 400, -5000), 360);
  // The right edge grows when dragged left.
  assert.equal(dragPanelWidth('right', 322, -150), 472);
  assert.equal(dragPanelWidth('right', 472, 100), 372);
  assert.equal(dragPanelWidth('right', 322, -5000), 600);
  assert.equal(dragPanelWidth('right', 400, 5000), 322);
  // Non-finite input is a programmer error, not a width.
  assert.throws(() => dragPanelWidth('left', Number.NaN, 10), /Drag start width must be finite/);
  assert.throws(() => dragPanelWidth('right', 322, Number.POSITIVE_INFINITY), /Drag delta must be finite/);
});
