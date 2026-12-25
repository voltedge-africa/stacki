// The apps running when the editor rested (src/lib/keptState.ts) are started again on return, each docked or popped out
// as it was. An app's own state is what it kept in its storage (docs/apps.md, "While nobody is using the editor").
import { useEffect } from 'react';
import { toRecord } from '../../../shared/core/record';
import { listApps } from '../../ipc/appsBridge';
import { offerKept, takeKept } from '../../lib/keptState';
import { launchApp, runningApps } from './appsRuntime';

const KEPT = 'apps.running';

interface KeptApp {
  readonly id: string;
  readonly mode: 'panel' | 'popup';
}

function keptAppsOf(kept: unknown): readonly KeptApp[] {
  return (Array.isArray(kept) ? kept : []).flatMap((entry: unknown): KeptApp[] => {
    const value = toRecord(entry);
    const id = value?.['id'];
    const mode = value?.['mode'];
    return typeof id === 'string' && (mode === 'panel' || mode === 'popup') ? [{ id, mode }] : [];
  });
}

export function useKeptApps(projectPath: string): void {
  useEffect(() => {
    let current = true;
    const returned = keptAppsOf(takeKept(KEPT));
    // Until they run again, a rest carries what was returned.
    let pending = returned;
    const stop = offerKept(KEPT, () => [...pending, ...runningApps().map((running) => ({ id: running.app.manifest.id, mode: running.mode }))]);
    if (returned.length > 0) {
      void listApps(projectPath).then((answer) => {
        if (current && answer.ok) {
          // In the order they were in: the last docked one is the one the side panel shows.
          for (const { id, mode } of returned) {
            const app = answer.value.find((installed) => installed.manifest.id === id);
            if (app !== undefined) {
              launchApp(app, mode);
            }
          }
          pending = [];
        }
      });
    }
    return () => {
      current = false;
      stop();
    };
  }, [projectPath]);
}
