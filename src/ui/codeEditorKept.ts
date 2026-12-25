// What a code editor keeps across the editor's rest (src/lib/keptState.ts): the cursor, the scroll, whether it had the
// keyboard, and its undo history. The history and the place are the text's own, so they are handed back only to an
// editor that shows the same text.
import { historyField } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { toRecord } from '../../shared/core/record';
import { offerKept, takeKept } from '../lib/keptState';

export interface KeptEditor {
  readonly anchor: number;
  readonly head: number;
  readonly scrollTop: number;
  readonly focused: boolean;
  /** CodeMirror's own history value, read back by CodeMirror's parser. */
  readonly history: unknown;
}

export function takeKeptEditor(name: string, text: string | undefined): KeptEditor | undefined {
  const kept = toRecord(takeKept(name));
  const state = toRecord(kept?.['state']);
  if (kept === undefined || state === undefined || state['doc'] !== text) {
    return undefined;
  }
  const { anchor, head, scrollTop, focused } = kept;
  if (typeof anchor !== 'number' || typeof head !== 'number' || typeof scrollTop !== 'number') {
    return undefined;
  }
  const history: unknown = EditorState.fromJSON(state, {}, { history: historyField }).field(historyField);
  return { anchor, head, scrollTop, focused: focused === true, history };
}

/** Puts `kept` back on a new `view` and offers the view's own state for the next rest. */
export function keepEditor(name: string, view: EditorView, kept: KeptEditor | undefined): () => void {
  if (kept !== undefined) {
    const end = view.state.doc.length;
    view.dispatch({ selection: { anchor: Math.min(kept.anchor, end), head: Math.min(kept.head, end) } });
    if (kept.focused) {
      view.focus();
    }
    // After CodeMirror has measured the document, or the scroll is cut to the little it has drawn.
    const scroller = view.scrollDOM;
    view.requestMeasure({ read: () => undefined, write: () => scroller.scrollTo({ top: kept.scrollTop }) });
  }
  return offerKept(name, () => ({
    anchor: view.state.selection.main.anchor,
    head: view.state.selection.main.head,
    scrollTop: view.scrollDOM.scrollTop,
    focused: view.hasFocus,
    state: toRecord(view.state.toJSON({ history: historyField })),
  }));
}
