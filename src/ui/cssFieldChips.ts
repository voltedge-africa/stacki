// The CSS chips a field of CSS draws (the style attribute's editor, a conditional style's branch).
//
// The chips are the style feature's (features/style/codeChips): the same ones every code window
// draws, with the Style panel's own pickers behind them. The fields live in features/props, which may
// not import that feature, so each shell that draws the props panel installs them here as its module
// loads (desktop's app/shell/cssChips.ts, Studio's Settings). With nothing installed a field is plain CSS text.
import type { Extension } from '@codemirror/state';
import { useState, type ReactNode } from 'react';

/** What a CSS editor needs for its chips: the extension, and the pickers a press opens. */
export interface CssFieldChips {
  readonly extension: Extension;
  /** Render it anywhere beside the editor. */
  readonly overlay: ReactNode;
}

/** The chips of an editor whose text is CSS declarations. A hook. */
export type CssFieldChipsHook = (text: 'stylesheet') => CssFieldChips;

const NO_CHIPS: CssFieldChips = { extension: [], overlay: undefined };
let installed: CssFieldChipsHook = () => NO_CHIPS;

/** Installs the chips, before the panel that draws the fields: a field already on screen stays as it was drawn. */
export function installCssFieldChips(useChips: CssFieldChipsHook): void {
  installed = useChips;
}

/** The chips of a field of CSS declarations. */
export function useCssFieldChips(): CssFieldChips {
  // Chosen once per field: a mounted component goes on calling the hook it first called.
  const [useChips] = useState(() => installed);
  return useChips('stylesheet');
}
