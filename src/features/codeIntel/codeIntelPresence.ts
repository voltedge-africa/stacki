// Which code editors a person can see. Code intelligence holds some hundreds of megabytes for them, so the host is told
// when the last visible one goes (closed, or hidden behind another panel) and when one is there again. Counted from the
// editors themselves, so a panel that only draws a field or a list never keeps the process.
import { StateEffect, type Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView } from '@codemirror/view';
import type { CodeIntelSession } from './codeIntelSession';

/** Dispatched to an editor that is seen again after being hidden. */
export const editorShown = StateEffect.define<undefined>();

/** The editors now visible, across every panel and window of the page. */
const visible = new Set<EditorView>();

export function codeIntelPresence(session: CodeIntelSession): Extension {
  return ViewPlugin.define((view) => {
    let wasHidden = false;
    const enter = (): void => {
      session.setVisibility('visible');
      if (!visible.has(view)) {
        visible.add(view);
        if (visible.size === 1) {
          session.tell('some');
        }
      }
    };
    const leave = (): void => {
      session.setVisibility('hidden');
      if (visible.delete(view) && visible.size === 0) {
        session.tell('none');
      }
    };
    // Where nothing can say what is on screen, an editor that exists counts as seen.
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (entries.at(-1)?.isIntersecting === true) {
          enter();
          if (wasHidden) {
            wasHidden = false;
            view.dispatch({ effects: editorShown.of(undefined) });
          }
        } else {
          wasHidden = true;
          leave();
        }
      });
      observer.observe(view.dom);
    } else {
      enter();
    }
    return {
      destroy: () => {
        observer?.disconnect();
        leave();
      },
    };
  });
}
