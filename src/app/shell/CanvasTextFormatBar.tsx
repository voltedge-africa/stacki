// The formatting bar over words selected on the canvas, and the `+` beside an empty block (CanvasTextTools.tsx), placed
// over the page while its text is typed on the canvas.
//
// They render into the document body rather than the canvas overlay layer: the
// layer is transformed and clips its contents, and the bubble is fixed, so
// inside the layer it would be cut off at the canvas edge.
import type { ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { useLiveValue } from '../../ui/liveValue';
import { canvasRichPlus, canvasTextSelection } from '../../features/preview/canvasTextSelection';
import { lazyPanel } from '../../ui/lazyPanel';
import type { CanvasRichPlus as CanvasRichPlusComponent, CanvasTextBubble as CanvasTextBubbleComponent } from './CanvasTextTools';

const CanvasTextBubble = lazyPanel<ComponentProps<typeof CanvasTextBubbleComponent>>(() =>
  import('./CanvasTextTools').then((module) => ({ default: module.CanvasTextBubble })),
);
const CanvasRichPlus = lazyPanel<ComponentProps<typeof CanvasRichPlusComponent>>(() =>
  import('./CanvasTextTools').then((module) => ({ default: module.CanvasRichPlus })),
);

export function CanvasTextFormatBar() {
  const selection = useLiveValue(canvasTextSelection);
  const plus = useLiveValue(canvasRichPlus);
  return (
    <>
      {selection && createPortal(<CanvasTextBubble key={selection.session} selection={selection} />, document.body)}
      {plus && createPortal(<CanvasRichPlus plus={plus} />, document.body)}
    </>
  );
}
