// A page that came back from rest: before anything is drawn it takes its record from the server and takes the record's
// name out of its address, so a reload after this is an ordinary one.
import { setKeptReturn } from '../../lib/keptState';
import { parseRestId } from '../../../shared/ipc/restRecord';
import { REST_QUERY } from '../../../shared/ipc/wireProtocol';
import { takeRestRecord } from '../../ipc/pageRestBridge';
import { setRestReturn } from '../../lib/restState';

/** Where the resting page leaves a press made on it (electron/http/restRoute.ts). */
const REST_PRESS_KEY = 'webstudio.rest.press';

export async function takeRestReturn(): Promise<void> {
  const address = new URL(window.location.href);
  const named = address.searchParams.get(REST_QUERY);
  if (named === null) {
    return;
  }
  address.searchParams.delete(REST_QUERY);
  window.history.replaceState(window.history.state, '', address);
  try {
    const record = await takeRestRecord(parseRestId(named));
    setKeptReturn(record?.view.kept ?? []);
    setRestReturn(record);
  } catch (error: unknown) {
    // The editor opens as it would on a reload; what the record held (the undo history) is gone with it.
    console.warn('[rest] the record of the resting page could not be taken:', error);
  }
}

/** The press made on the resting page, once. */
export function takeRestPress(): { readonly x: number; readonly y: number } | undefined {
  try {
    const kept = window.sessionStorage.getItem(REST_PRESS_KEY);
    window.sessionStorage.removeItem(REST_PRESS_KEY);
    const value: unknown = kept === null ? undefined : JSON.parse(kept);
    if (typeof value !== 'object' || value === null || !('x' in value) || !('y' in value)) {
      return undefined;
    }
    const { x, y } = value;
    return typeof x === 'number' && typeof y === 'number' ? { x, y } : undefined;
  } catch {
    return undefined;
  }
}
