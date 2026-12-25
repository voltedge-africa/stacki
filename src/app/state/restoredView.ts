// What a page that came back from rest starts with, read by the state hooks as they first run, so the first frame has
// the panels, breakpoint and undo history the person left (src/app/state/appRest.ts restores the rest).
import { assert } from '../../../shared/core/assert';
import type { MessageRef } from '../../../shared/core/i18n/messageReference';
import type { MessageKey, TypedMessageRef } from '../../../shared/properties/i18n/messageRef';
import { messages as english } from '../../../shared/properties/i18n/messages/en/index';
import { revivedCommand, revivedFiles } from '../model/storedSteps';
import { restReturn } from '../../lib/restState';
import { toDigest } from '../../../shared/core/brand';
import type { RestStep } from '../../../shared/ipc/restRecord';
import type { AppHistory, HistoryEntry, LeftTab, RightTab } from '../appTypes';
import { seededLeftTabOf } from '../model/seededLeftTab';

// The record's reference was made by this app from a catalog key; a page of the same build reads it back.
function typedRef(reference: MessageRef): TypedMessageRef {
  const key = reference.key;
  assert(isMessageKey(key), 'A recorded step is named by a message of this build');
  return { ...reference, key };
}

function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(english, key);
}

/** The left panel as it was: `tab` undefined is a closed panel. Undefined altogether on an ordinary start. */
export function restoredLeftTab(): { readonly tab: LeftTab } | undefined {
  const view = restReturn()?.view;
  if (view === undefined) {
    return undefined;
  }
  if (view.leftTab === undefined || view.leftTab === 'ai') {
    return { tab: view.leftTab };
  }
  return { tab: seededLeftTabOf(view.leftTab).tab };
}

export function restoredRightTab(): RightTab | undefined {
  return restReturn()?.view.rightTab;
}

export function restoredHistory(): AppHistory {
  const history = restReturn()?.history;
  const step = (kept: RestStep): HistoryEntry => {
    if (kept.kind === 'command') {
      const { label, labelRef } = kept;
      return {
        kind: 'cmd',
        ...revivedCommand(kept.step),
        ...(label === undefined ? {} : { label }),
        ...(labelRef === undefined ? {} : { labelRef: typedRef(labelRef) }),
      };
    }
    const { applied, label, files } = kept;
    return {
      kind: 'edits',
      record: { outcome: { tag: 'applied', applied: applied.map((write) => ({ checksum: toDigest(write.checksum), inverse: write.inverse })) } },
      ...(label === undefined ? {} : { label }),
      ...(files === undefined ? {} : { files: revivedFiles(files) }),
    };
  };
  return { past: history?.past.map(step) ?? [], future: history?.future.map(step) ?? [], lastPush: 0, lastKey: undefined };
}
