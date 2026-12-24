// The selected frame's settings over the canvas (AppShell.tsx CanvasFramePopup), with the scope its color swatches are
// painted in. Loaded when a frame is first selected: its fields are the Style panel's.
import { useMemo, type ReactNode } from 'react';
import { ComponentCanvasFramePopup } from '../../features/preview/componentCanvas/ComponentCanvasFramePopup';
import type { CanvasOpen, ComponentCanvasControl } from '../../features/preview/componentCanvas/componentCanvasSession';
import { rootSwatchScope, SwatchScopeContext } from '../../features/style/model/computedColor';
import { useSharedVars } from '../../features/style/sharedVars';

export function DesktopFramePopup({ canvas, state }: { readonly canvas: ComponentCanvasControl; readonly state: CanvasOpen }) {
  return (
    <CanvasSwatches>
      <ComponentCanvasFramePopup canvas={canvas} state={state} />
    </CanvasSwatches>
  );
}

// The popover's swatches are not an element's styles: a frame background is drawn on the canvas page, so a
// `var(--background)` in it is resolved on that page's root element (where a site declares its theme), with or
// without a selection, instead of against a selected element, which painted a checkerboard while none was.
function CanvasSwatches({ children }: { readonly children: ReactNode }) {
  const { vars } = useSharedVars({ active: true });
  const scope = useMemo(() => rootSwatchScope(vars), [vars]);
  return <SwatchScopeContext.Provider value={scope}>{children}</SwatchScopeContext.Provider>;
}
