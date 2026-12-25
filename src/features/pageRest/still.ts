// The picture of the editor the resting page shows: its chrome as plain coloured blocks and the canvas's own picture.
// Not the document: a serialised DOM would cost the resting page what the editor cost.
import type { RestBlock, RestStill } from '../../../shared/ipc/restRecord';

/** How far into the tree the chrome's blocks are looked for: its bars, panels and their headers. */
const BLOCK_DEPTH = 5;
/** Smaller than this on screen is detail, not chrome. A still may look rougher for it; nothing is lost. */
const BLOCK_AREA_PX = 1_500;
const CLEAR = 'rgba(0, 0, 0, 0)';

function blocksOf(root: Element): RestBlock[] {
  const blocks: RestBlock[] = [];
  // Ends: each element is visited once, and only BLOCK_DEPTH levels deep.
  let level: Element[] = [...root.children];
  for (let depth = 0; depth < BLOCK_DEPTH; depth += 1) {
    for (const element of level) {
      const { x, y, width, height } = element.getBoundingClientRect();
      const color = window.getComputedStyle(element).backgroundColor;
      if (color !== CLEAR && width * height >= BLOCK_AREA_PX && element.localName !== 'iframe') {
        blocks.push({ x, y, width, height, color });
      }
    }
    level = level.flatMap((element) => [...element.children]);
  }
  return blocks;
}

export function editorStill(page: Document, canvas: { readonly frame: Element | undefined; readonly picture: string | undefined }): RestStill {
  const own = window.getComputedStyle(page.body).backgroundColor;
  const box = canvas.frame?.getBoundingClientRect();
  return {
    background: own === CLEAR ? window.getComputedStyle(page.documentElement).backgroundColor : own,
    blocks: blocksOf(page.body),
    canvas: box === undefined ? undefined : { x: box.x, y: box.y, width: box.width, height: box.height, picture: canvas.picture },
  };
}
