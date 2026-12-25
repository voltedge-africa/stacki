// The file calls of a component made from the selection (componentCreation.ts createdComponentFiles), built from what is
// known about the file. The step that was just made and the same step brought back as data call main the same way.
import type { Digest } from '../../../shared/core/brand';
import type { StoredStep } from '../../../shared/ipc/storedStep';
import { confirmDialog } from '../../ui/ConfirmDialog';
import type { Translator } from '../../lib/i18n/localeContext';
import { createComponentFromPayload, discardProjectComponent } from '../../ipc/appBridge';
import type { StepFiles } from '../appTypes';
import { createdComponentFiles } from './componentCreation';

export interface CreatedComponent {
  readonly projectPath: string;
  /** The `component:create` payload that made it, which makes it again. */
  readonly input: unknown;
  readonly path: string;
  readonly rel: string;
  /** The folders the file's creation made, so Undo takes them back with it once they are empty. */
  readonly folders: Awaited<ReturnType<typeof createComponentFromPayload>>['folders'];
  readonly checksum: Digest;
  readonly onDisk: boolean;
}

export function componentFilesOf(made: CreatedComponent, app: { readonly translate: Translator; readonly rescan: () => Promise<void> }): StepFiles {
  const { projectPath, input, path, rel } = made;
  // Redo may make the folders again, or find them there.
  let folders = made.folders;
  return createdComponentFiles(
    {
      discard: async ({ checksum, force }) => (await discardProjectComponent({ projectPath, path, checksum, force, folders })).outcome,
      create: async () => {
        const again = await createComponentFromPayload(input);
        folders = again.folders;
        return again.checksum;
      },
      confirmDelete: async () =>
        (await confirmDialog({
          title: app.translate('shell.component.deleteTitle', { rel }),
          body: app.translate('shell.component.deleteBody'),
          confirmLabel: app.translate('shell.component.deleteConfirm'),
          cancelLabel: app.translate('shell.component.deleteKeep'),
          danger: true,
        })) === true,
      rescan: app.rescan,
    },
    { checksum: made.checksum, onDisk: made.onDisk },
    (state): StoredStep => ({ kind: 'createdComponent', projectPath, input, path, rel, folders, checksum: state.checksum, onDisk: state.onDisk }),
  );
}
