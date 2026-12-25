// What the CMS views keep across the editor's rest (src/lib/keptState.ts): the connected collection and entry open, and
// the item picked in a data file.
import { toRecord } from '../../../shared/core/record';
import { ASTRO_CONTENT_SOURCE } from '../../../shared/properties/astroContent';
import { parseCmsConnection } from '../../../shared/properties/cmsConnections';
import type { RemoteCmsSelection } from './remoteCmsShared';

export const keptIndex = (kept: unknown): number | undefined => (typeof kept === 'number' && Number.isSafeInteger(kept) && kept >= 0 ? kept : undefined);

export function keptRemoteSelection(kept: unknown): RemoteCmsSelection | undefined {
  const value = toRecord(kept);
  const connection = toRecord(value?.['connection']);
  const collection = value?.['collection'];
  if (connection === undefined || typeof collection !== 'string') {
    return undefined;
  }
  const item = toRecord(value?.['item']);
  const id = item?.['id'];
  const title = item?.['title'];
  return {
    connection: connection['kind'] === 'astro' ? ASTRO_CONTENT_SOURCE : parseCmsConnection(connection),
    collection,
    item: typeof id === 'string' && typeof title === 'string' ? { id, title } : undefined,
    ...(value?.['mode'] === 'settings' ? { mode: 'settings' as const } : {}),
  };
}
