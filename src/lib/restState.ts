// What the editor's rest (src/features/pageRest, src/app/state/appRest.ts) shares across layers: the record this page
// was started with, when it replaced a resting one, and what only some part of the page knows about itself.
import type { RestRecord, RestView } from '../../shared/ipc/restRecord';

let returned: RestRecord | undefined;

/** Set once, before the first render, by a page that came back from rest. */
export function setRestReturn(record: RestRecord | undefined): void {
  returned = record;
}

/** The record this page is restoring from; undefined on an ordinary start, and once the restore is done. */
export function restReturn(): RestRecord | undefined {
  return returned;
}

let callsInFlight: () => readonly string[] = () => [];

export function reportCallsInFlight(read: () => readonly string[]): void {
  callsInFlight = read;
}

/** The channels of the calls the server has not answered yet. */
export function bridgeCallsInFlight(): readonly string[] {
  return callsInFlight();
}

type NavigatorRows = RestView['navigator'];

export interface NavigatorMemory {
  readonly read: () => NavigatorRows;
  readonly write: (rows: NavigatorRows) => void;
}

let navigator: NavigatorMemory | undefined;
// Rows to open once a Navigator is there to take them: the panel may mount after the restore that names them.
let waiting: NavigatorRows | undefined;

export function offerNavigatorMemory(memory: NavigatorMemory): () => void {
  navigator = memory;
  if (waiting !== undefined) {
    memory.write(waiting);
    waiting = undefined;
  }
  return () => {
    if (navigator === memory) {
      navigator = undefined;
    }
  };
}

export function readNavigatorRows(): NavigatorRows {
  return navigator?.read() ?? [];
}

export function writeNavigatorRows(rows: NavigatorRows): void {
  if (navigator === undefined) {
    waiting = rows;
  } else {
    navigator.write(rows);
  }
}
