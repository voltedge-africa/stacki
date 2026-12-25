// What is on screen that a new page could not bring back exactly. The editor rests only when nothing here (and nothing
// in its own state, src/app/state/appRest.ts) says otherwise: resting loses nothing because it does not happen over
// anything it cannot restore.

export type DomBlocker = 'overlay' | 'unsaved-field' | 'search' | 'media' | 'frame' | 'code-editor';

const OVERLAYS = '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]';

export interface FieldWatch {
  /** Whether the field that has the keyboard holds other text than it had when it got it. */
  readonly unsaved: () => boolean;
  readonly stop: () => void;
}

function fieldText(target: Element): string | undefined {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return target.value;
  }
  return target instanceof HTMLElement && target.isContentEditable ? (target.textContent ?? '') : undefined;
}

export function watchFields(page: Document): FieldWatch {
  let held: { readonly field: Element; readonly text: string } | undefined;
  const hold = (field: Element): void => {
    const text = fieldText(field);
    held = text === undefined ? undefined : { field, text };
  };
  const focused = (event: Event): void => {
    if (event.target instanceof Element) {
      hold(event.target);
    }
  };
  page.addEventListener('focusin', focused, true);
  return {
    unsaved: () => {
      const active = page.activeElement;
      // A kept code editor is no field: what is typed in it is either saved or held by the editor's own state.
      if (active === null || fieldText(active) === undefined || active.closest('[data-rest-kept]') !== null) {
        return false;
      }
      // Focused before the watch began: what it held then is unknown.
      return held?.field !== active || held.text !== fieldText(active);
    },
    stop: () => page.removeEventListener('focusin', focused, true),
  };
}

function shown(element: Element): boolean {
  return element.getClientRects().length > 0;
}

export function domBlocker(page: Document, fields: FieldWatch): DomBlocker | undefined {
  if ([...page.querySelectorAll(OVERLAYS)].some(shown)) {
    return 'overlay';
  }
  if (fields.unsaved()) {
    return 'unsaved-field';
  }
  if ([...page.querySelectorAll<HTMLInputElement>('input[type="search"], .panel-search input')].some((input) => input.value !== '')) {
    return 'search';
  }
  if ([...page.querySelectorAll<HTMLMediaElement>('video, audio')].some((media) => !media.paused)) {
    return 'media';
  }
  // A frame that is not the canvas holds its own state, unless it is an app's that can be loaded again (AppFrame.tsx).
  if ([...page.querySelectorAll('iframe')].some((frame) => !frame.src.endsWith('#avb-design') && frame.dataset['restReload'] === undefined)) {
    return 'frame';
  }
  // The cursor in a code editor lives only in this page, unless the editor keeps it (src/ui/codeEditorKept.ts). A
  // field's code editor without the cursor shows what the page holds; the code window is held by the editor's own state
  // (appRest.ts). Terminals are put away by the rest itself.
  const focused = [...page.querySelectorAll('.cm-editor.cm-focused')];
  return focused.every((editor) => editor.closest('[data-rest-kept]') !== null) ? undefined : 'code-editor';
}
