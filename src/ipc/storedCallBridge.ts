// Sends one call of a stored undo step (shared/ipc/storedStep.ts): the payload is read by its channel's own parser and
// sent, and a refusal is thrown with its words, as the history shows a failed step.
import { toRecord } from '../../shared/core/record';
import { parseIpcPayload } from '../../shared/ipc/ipcPayloads';
import type { StepChannel, StoredCall } from '../../shared/ipc/storedStep';

const SEND: Readonly<Record<StepChannel, (payload: unknown) => Promise<unknown>>> = {
  'apps:files': (payload) => window.avb.appFiles(parseIpcPayload('apps:files', payload)),
  'apps:storageSet': (payload) => window.avb.appStorageSet(parseIpcPayload('apps:storageSet', payload)),
  'assets:move': (payload) => window.avb.moveAsset(parseIpcPayload('assets:move', payload)),
  'assets:rename': (payload) => window.avb.renameAsset(parseIpcPayload('assets:rename', payload)),
  'cms:editConstants': (payload) => window.avb.editCmsConstants(parseIpcPayload('cms:editConstants', payload)),
  'cms:write': (payload) => window.avb.writeCms(parseIpcPayload('cms:write', payload)),
  'component:revertRename': (payload) => window.avb.revertComponentRename(parseIpcPayload('component:revertRename', payload)),
  'config:revert': (payload) => window.avb.revertConfigOptions(parseIpcPayload('config:revert', payload)),
  'content:remoteEdit': (payload) => window.avb.contentRemoteEdit(parseIpcPayload('content:remoteEdit', payload)),
  'css:renameVariables': (payload) => window.avb.renameCssVariables(parseIpcPayload('css:renameVariables', payload)),
  'files:rename': (payload) => window.avb.renameFileEntry(parseIpcPayload('files:rename', payload)),
  'files:transfer': (payload) => window.avb.transferFileEntries(parseIpcPayload('files:transfer', payload)),
  'fonts:revert': (payload) => window.avb.revertFonts(parseIpcPayload('fonts:revert', payload)),
  'lintAudits:revert': (payload) => window.avb.revertLintAudits(parseIpcPayload('lintAudits:revert', payload)),
  'packages:start': (payload) => window.avb.startPackageChange(parseIpcPayload('packages:start', payload)),
  'page:revertSettings': (payload) => window.avb.revertPageSettings(parseIpcPayload('page:revertSettings', payload)),
  'project:writeMetadata': (payload) => window.avb.writeProjectMetadata(parseIpcPayload('project:writeMetadata', payload)),
  'redirects:revert': (payload) => window.avb.revertRedirects(parseIpcPayload('redirects:revert', payload)),
  'seo:revert': (payload) => window.avb.revertSeo(parseIpcPayload('seo:revert', payload)),
  'style:restoreSelectors': (payload) => window.avb.restoreSelectors(parseIpcPayload('style:restoreSelectors', payload)),
  'style:writeFile': (payload) => window.avb.writeStyleFile(parseIpcPayload('style:writeFile', payload)),
  'trace:revert': (payload) => window.avb.revertTracedLiteral(parseIpcPayload('trace:revert', payload)),
};

export async function sendStoredCall(call: StoredCall): Promise<void> {
  const answer = toRecord(await SEND[call.channel](call.payload));
  // A storage write answers `ok` around whether it was applied.
  const value = toRecord(answer?.['value']);
  if (value?.['applied'] === false) {
    throw new Error(String(value['reason']));
  }
  if (answer?.['ok'] !== false) {
    return;
  }
  const error = answer['error'];
  const detail = toRecord(error);
  const words = [error, detail?.['message'], answer['message'], detail?.['code']].find((value) => typeof value === 'string');
  throw new Error(typeof words === 'string' ? words : `${call.channel} was refused`);
}
