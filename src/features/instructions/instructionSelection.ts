// The file the Instructions panel has open, shared by the panel (which picks it)
// and the reading view over the canvas (which shows it). Kept here rather than in
// the app's state: nothing else in the app reads it, and the two components sit
// in different parts of the shell. One window opens one project, so one value.
import { assert } from '../../../shared/core/assert';
import { createStore, useStoreSelector } from '../../ui/createStore';

export interface InstructionSelection {
  readonly projectPath: string;
  readonly file: string;
}

const selected = createStore<InstructionSelection | undefined>(undefined);

export function selectedInstruction(): InstructionSelection | undefined {
  return selected.get();
}

export function selectInstruction(next: InstructionSelection | undefined): void {
  assert(next === undefined || next.file.length > 0, 'A selected instruction names a file');
  const current = selected.get();
  if (next?.file === current?.file && next?.projectPath === current?.projectPath) {
    return;
  }
  selected.set(next);
}

/** The open file for `projectPath`; a selection left from another project reads as none. */
export function useInstructionSelection(projectPath: string): string | undefined {
  return useStoreSelector(selected, (selection) => (selection?.projectPath === projectPath ? selection.file : undefined));
}
