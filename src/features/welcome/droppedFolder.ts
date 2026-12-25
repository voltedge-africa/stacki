// A folder dropped on a browser's page, as a path the server can open. A browser tells the page what is in the folder
// and never where it is. The server is on the person's own computer, so the folder is nearly always on a disk it can
// read: it is looked for by its name and everything directly in it, and opened where it lies, so an edit is an edit of
// the person's own files. Where it is not found, the person says which it is: a folder to point at, or one to be
// copied to where they choose.
import type { FolderOpenChoice } from '../../../shared/ipc/folderOpen';
import { parseFolderFoundReply, parseFolderPathReply } from '../../../shared/ipc/hostAsks';
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import type { Result } from '../../../shared/core/result';
import { fileSender } from '../../ipc/droppedFiles';
import { entriesOf } from '../../ipc/transport/uploads';
import type { Translator } from '../../lib/i18n/localeContext';
import { choiceDialog } from '../../ui/ConfirmDialog';
import { folderFailureKey, pickOnServer } from '../../ui/hostQuestions';
import { inspectFolder } from './welcomeBridge';

/** Reinstalled when the project opens, and made for the computer it was installed on. */
const LEFT_OUT = ['node_modules'] as const;

export interface DroppedFolderSteps {
  readonly translate: Translator;
  /** Says how a copy under way is going; undefined when it is over. */
  readonly progress: (message: string) => void;
}

/** What is in the dropped folder, once it has a place the server can read; undefined when the person gave it up. */
export async function openDroppedFolder(folder: FileSystemDirectoryEntry, steps: DroppedFolderSteps): Promise<Result<FolderOpenChoice, string> | undefined> {
  const place = await placeOf(folder, steps);
  return place === undefined || !place.ok ? place : inspectFolder(place.value);
}

async function placeOf(folder: FileSystemDirectoryEntry, { translate, progress }: DroppedFolderSteps): Promise<Result<string, string> | undefined> {
  const entries = (await entriesOf(folder)).map((entry) => ({ name: entry.name, kind: entry.isDirectory ? ('folder' as const) : ('file' as const) }));
  const found = parseFolderFoundReply(await window.avb.findDroppedFolder(parseIpcPayload('folders:find', { name: folder.name, entries })));
  if (found.ok && found.value !== undefined) {
    return { ok: true, value: found.value };
  }
  const { name } = folder;
  const answer = await choiceDialog({
    title: translate('host.drop.title', { name }),
    body: translate('host.drop.body'),
    choices: [
      { id: 'find', label: translate('host.drop.find'), hint: translate('host.drop.findHint'), recommended: true },
      { id: 'copy', label: translate('host.drop.copy'), hint: translate('host.drop.copyHint') },
    ],
  });
  if (answer === 'find') {
    const [picked] = (await pickOnServer({ title: translate('host.drop.findTitle', { name }), choose: 'folder', filters: [] })) ?? [];
    return picked === undefined ? undefined : { ok: true, value: picked };
  }
  const sender = fileSender();
  if (answer !== 'copy' || sender === undefined) {
    return undefined;
  }
  const [parent] = (await pickOnServer({ title: translate('host.drop.copyTitle', { name }), choose: 'folder', filters: [] })) ?? [];
  if (parent === undefined) {
    return undefined;
  }
  progress(translate('host.drop.copying', { name }));
  const uploaded = await sender.folder(folder, { leaveOut: LEFT_OUT });
  const kept = parseFolderPathReply(await window.avb.keepUploadedFolder(parseIpcPayload('folders:keep', { uploaded, parent })));
  return kept.ok ? kept : { ok: false, error: translate(folderFailureKey(kept.reason)) };
}
