// Goal: in Studio, the Frontmatter manager's Switch component… opens the Components panel to choose, and Switch asset…
// on an image opens the Assets panel, the same way Desktop does, because both run the shared modules rather than a copy.
// Methodology: ask the shared presentation rule how an image and a video switch open, then drive the vendored follower
// with Studio's panel names: a pick and a Cancel go back to the panel that was open (none included), leaving for another
// panel stays there, and an invalid request is refused. The rendered menu, the row click and the writes are covered
// against the same files by the Desktop suite `test/renderer/props/frontmatterRowMenu.test.js`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerComponentRequest, endComponentRequest, followComponentPicks, requestComponent } from '../vendor/stacki/src/ui/componentPick';
import { assetSwitchPresentation } from '../vendor/stacki/src/features/props/frontmatter/assetSwitch';
import type { Panel } from '../src/app/EditorRail';

test('an image switch asks for the panel, which Studio answers with its Assets panel', () => {
  assert.equal(assetSwitchPresentation('image', 'menu'), 'panel');
  assert.equal(assetSwitchPresentation('video', 'menu'), 'overlay');
});

test('the follower with Studio’s panels: back after a pick or Cancel, put after leaving', () => {
  for (const start of ['navigator', 'properties', undefined] as const) {
    let panel: Panel | undefined = start;
    const stop = followComponentPicks<Panel | undefined>('components', (update) => {
      panel = update(panel);
    });
    const request = { name: 'Card', current: 'src/components/Card.astro', onPick: () => undefined };
    requestComponent(request);
    assert.equal(panel, 'components');
    answerComponentRequest('src/components/Tile.astro');
    assert.equal(panel, start);
    requestComponent(request);
    endComponentRequest('cancelled');
    assert.equal(panel, start);
    requestComponent(request);
    panel = 'assets';
    endComponentRequest('left');
    assert.equal(panel, 'assets');
    stop();
  }
  assert.throws(() => requestComponent({ name: 'Card', current: '', onPick: () => undefined }), /names the component in use/);
});
