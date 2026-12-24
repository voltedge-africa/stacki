// Which undo and redo presses in a field are the app's, not the field's: the field says so on its element with
// data-app-undo, and the key and menu routes (appShortcuts.ts) read it. Empty means both, as the Content field says;
// a token field names the steps (`undo redo`, or `undo` while it has typing of its own to bring back).

export type AppUndoStep = 'undo' | 'redo';

export function appUndoField(target: unknown, step: AppUndoStep): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const steps = target.closest('[data-app-undo]')?.getAttribute('data-app-undo') ?? undefined;
  if (steps === undefined) {
    return false;
  }
  return steps === '' || steps.split(' ').includes(step);
}
