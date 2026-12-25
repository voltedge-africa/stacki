// The editor's two calls for resting (shared/ipc/hostAsks.ts `rest:keep`, `rest:take`), their replies parsed.
import { record, text } from '../../shared/core/boundary';
import { parseRestRecord, type RestRecord } from '../../shared/ipc/restRecord';

/** `fresh`: the shell is replacing this page's process. `page`: the page goes to its resting address itself. */
export function keepRestRecord(id: string, kept: RestRecord): Promise<'fresh' | 'page'> {
  return window.avb.keepRestRecord({ id, record: kept }).then((input) => (text(record(input)['by']) === 'fresh' ? 'fresh' : 'page'));
}

export function takeRestRecord(id: string): Promise<RestRecord | undefined> {
  return window.avb.takeRestRecord({ id }).then((input) => {
    const taken: unknown = record(input)['record'];
    return taken === undefined ? undefined : parseRestRecord(taken);
  });
}
