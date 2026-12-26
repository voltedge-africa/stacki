import { useAssetHistory } from './useAssetHistory';
import { useCallback, useEffect } from 'react';
import WebstudioAssetsPanel from '../../../vendor/webstudio/src/features/assets/AssetsPanel';
import { clearAssetRequest, type AssetRequest } from '../../../vendor/webstudio/src/ui/assetPick';
import type { Project } from '../project/projectClient';

interface Props {
  readonly project: Project;
  readonly refresh: () => void;
  readonly error: (error: unknown) => void;
  readonly pick: AssetRequest | undefined;
}
export function AssetsPanel({ refresh, error, pick }: Props) {
  const recordUndo = useAssetHistory(error);
  // A failure is an error toast; anything else (a copied link) is a notice.
  const showToast = useCallback((message: string, kind: 'error' | 'success') => error(kind === 'error' ? new Error(message) : message), [error]);
  useEffect(() => {
    window.addEventListener('studio:assets-changed', refresh);
    return () => window.removeEventListener('studio:assets-changed', refresh);
  }, [refresh]);
  return (
    <WebstudioAssetsPanel
      project={{ path: 'studio' }}
      showToast={showToast}
      onRecordUndo={recordUndo}
      pick={
        pick && {
          ...pick,
          onPick: (file, entry) => {
            pick.onPick(file, entry);
            clearAssetRequest();
          },
          ...(pick.onPickURL === undefined
            ? {}
            : {
                onPickURL: (url: string) => {
                  pick.onPickURL?.(url);
                  clearAssetRequest();
                },
              }),
        }
      }
      onPickCancel={clearAssetRequest}
    />
  );
}
