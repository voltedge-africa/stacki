// What the canvas shows beside words being typed on it: the formatting bubble over a selection (the Settings Content
// field's own buttons and link field), and the `+` beside an empty block. Loaded when the first of them is wanted
// (CanvasTextFormatBar.tsx): they bring the rich text field with them.
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { RichFormatButtons, RichLinkField, richBubblePlace, type BubblePosition } from '../../features/props/RichFormatButtons';
import type { CanvasRichPlusState, CanvasTextSelectionState } from '../../features/preview/canvasTextSelection';
import { BLOCK_PLUS_PX, BlockInsertButton, pickMedia } from '../../ui/HtmlField';
import { HtmlLinkEditor } from '../../ui/HtmlLinkEditor';

const PLUS_GAP_PX = 8;

// Left of the empty block, where there is no text; with no room there (a block at the canvas's own left edge), at the
// far end of the block's own empty line. Either way it covers no words. In the window's pixels, so its size does not
// follow the canvas's zoom.
export function plusPlace(plus: Pick<CanvasRichPlusState, 'box' | 'leftMin'>): { readonly left: number; readonly top: number } {
  const beside = plus.box.x - BLOCK_PLUS_PX - PLUS_GAP_PX;
  const inside = plus.box.x + Math.max(0, plus.box.w - BLOCK_PLUS_PX - PLUS_GAP_PX);
  const top = plus.box.y + Math.floor((plus.box.h - BLOCK_PLUS_PX) / 2);
  return { left: beside >= plus.leftMin ? beside : inside, top };
}

// The `+` beside an empty block of rich text being typed on the canvas: the rich text dialog's menu, in its order. An
// image or a video comes from the asset picker, or an address typed in the field it opens beside the block.
export function CanvasRichPlus({ plus }: { readonly plus: CanvasRichPlusState }) {
  const [address, setAddress] = useState<'link' | 'image' | 'video'>();
  const place = plusPlace(plus);
  const insert = (kind: 'link' | 'image' | 'video', value: string) => {
    setAddress(undefined);
    plus.choose(kind === 'link' ? { kind: 'link', href: value } : { kind: 'media', media: kind, address: value });
  };
  return (
    <div className="canvas-rich-plus" style={{ position: 'fixed', left: place.left, top: place.top, zIndex: 40 }} onPointerDownCapture={plus.hold}>
      <BlockInsertButton
        onDismiss={plus.resume}
        onChoose={(choice) => {
          if (choice.kind === 'media') {
            setAddress(choice.media);
            pickMedia(choice.media, (value) => insert(choice.media, value));
          } else if (choice.kind === 'link') {
            setAddress('link');
          } else {
            plus.choose(choice);
          }
        }}
      />
      {address && (
        <HtmlLinkEditor
          bubble={{ kind: 'edit', href: '', place: { top: 26, left: 0 } }}
          onEdit={() => {}}
          onApply={(value) => insert(address, value)}
          onRemove={() => {
            setAddress(undefined);
            plus.resume();
          }}
          onClose={() => {
            setAddress(undefined);
            plus.resume();
          }}
        />
      )}
    </div>
  );
}

export function CanvasTextBubble({ selection }: { readonly selection: CanvasTextSelectionState }) {
  const { bubble } = selection;
  const element = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<BubblePosition | undefined>(undefined);
  const [linking, setLinking] = useState(false);
  const [url, setURL] = useState('');
  useLayoutEffect(() => {
    setPosition(element.current ? richBubblePlace(bubble, element.current) : undefined);
  }, [bubble, linking]);
  const style: CSSProperties = {
    left: position ? position.left : bubble.x,
    top: position ? position.top : bubble.top - 10,
    visibility: position ? 'visible' : 'hidden',
  };
  const endLink = (value: string | undefined) => {
    setLinking(false);
    setURL('');
    selection.endLink(value);
  };
  return (
    <div ref={element} className={`rich-bubble ${position?.below ? 'below' : ''}`} style={style} onMouseDown={(event) => event.stopPropagation()}>
      {linking ? (
        <RichLinkField value={url} onChange={setURL} onApply={() => endLink(url)} onCancel={() => endLink(undefined)} onBlur={() => endLink(undefined)} />
      ) : (
        <RichFormatButtons
          states={selection.states}
          onExec={(command) => selection.press({ kind: 'exec', command })}
          onWrap={(tag) => selection.press({ kind: 'wrap', tag })}
          onLink={() => {
            selection.beginLink();
            setLinking(true);
          }}
        />
      )}
    </div>
  );
}
