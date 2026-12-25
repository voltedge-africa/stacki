// The same still the resting page showed, over the editor while it restores, so the window never shows a half-restored
// editor. It takes no pointer: a press lands on the control, or on the canvas's press catcher, underneath.
import type { RestStill } from '../../../shared/ipc/restRecord';

export function RestStillCover({ still }: { readonly still: RestStill }) {
  const canvas = still.canvas;
  return (
    <div aria-hidden="true" data-rest-cover="" style={{ position: 'fixed', inset: 0, zIndex: 2147483646, pointerEvents: 'none', background: still.background }}>
      {still.blocks.map((block, index) => (
        <i key={index} style={{ position: 'fixed', left: block.x, top: block.y, width: block.width, height: block.height, background: block.color }} />
      ))}
      {canvas?.picture !== undefined && (
        <img alt="" src={canvas.picture} style={{ position: 'fixed', left: canvas.x, top: canvas.y, width: canvas.width, height: canvas.height }} />
      )}
    </div>
  );
}
