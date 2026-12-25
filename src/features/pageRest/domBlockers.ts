// What is on screen that a new page could not bring back exactly. The editor rests only when nothing here (and nothing
// in its own state, src/app/state/appRest.ts) says otherwise: resting loses nothing because it does not happen over
// anything it cannot restore.

export type DomBlocker = 'overlay' | 'unsaved-field' | 'search' | 'media' | 'frame' | 'code-editor' | 'terminal';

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
      if (active === null || fieldText(active) === undefined) {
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
  // A frame that is not the canvas holds its own state: an installed app's panel, none of which can say how to restore it.
  if ([...page.querySelectorAll('iframe')].some((frame) => !frame.src.endsWith('#avb-design'))) {
    return 'frame';
  }
  // The cursor in a code editor, and a terminal's scrollback, live only in this page. A field's code editor without the
  // cursor shows what the page holds; the Files and code windows are held by the editor's own state (appRest.ts).
  if (page.querySelector('.cm-editor.cm-focused') !== null) {
    return 'code-editor';
  }
  return page.querySelector('.xterm') === null ? undefined : 'terminal';
}
