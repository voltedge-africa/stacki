// The one interpreter of an undo step held as data (shared/ipc/storedStep.ts): the step a page brought back from rest
// runs where the page that recorded it ran its own functions. Each direction answers the step as it then stands (a
// server token is often replaced by the next one), which is what the history holds afterwards.
import { assert } from '../../../shared/core/assert';
import { data } from '../../../shared/core/boundary';
import { LIMITS } from '../../../shared/core/limits';
import { toDigest } from '../../../shared/core/brand';
import { toFilePath } from '../../../shared/core/brand';
import type { PageFollow, StoredStep } from '../../../shared/ipc/storedStep';
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import { parseInverse } from '../../../shared/ipc/pageSave';
import { parseBreakpointsSource } from '../../../shared/properties/projectBreakpoints';
import type { Translator } from '../../lib/i18n/localeContext';
import { propertyErrorTextFor } from '../../lib/i18n/propertyErrorText';
import { editProjectPage } from '../../ipc/appBridge';
import { readText, writeText } from '../../ipc/bridge';
import { restoreBreakpointSyncRequest } from '../../ipc/breakpointSyncBridge';
import { duplicateProjectComponent, removeProjectComponent, restoreRemovedProjectComponent } from '../../ipc/componentOpsBridge';
import { breakpointsStore } from '../../ipc/projectBreakpoints';
import { sendStoredCall } from '../../ipc/storedCallBridge';
import { revertComponentProperties } from '../../features/componentProperties/propertiesBridge';
import { readCms, writeCms } from '../../features/cms/cmsBridge';
import { revivedPinRemoval } from '../../features/ai/pins/pinStore';
import type { StepFiles, UndoCommand } from '../appTypes';
import { changeContentField } from './canvasTextContent';
import { movedStyleFiles, plainStepFiles, sequencedFiles } from './componentCreation';
import { componentFilesOf } from './createdComponentCalls';
import { rewrite } from '../shell/dynamicPropWrite';

/** What a step needs of the editor that runs it. Installed by the project window (setStepContext). */
export interface StepContext {
  readonly translate: Translator;
  readonly rescan: () => Promise<void>;
  /** After a property batch: the panel, the page and the scan are read again. */
  readonly completePropertySave: () => Promise<void>;
  /** The canvas follows a page the step moved or removed. */
  readonly follow: (follow: PageFollow, direction: Direction) => Promise<void>;
}

type Direction = 'undo' | 'redo';

let installed: StepContext | undefined;

export function setStepContext(context: StepContext): void {
  installed = context;
}

// Steps are revived before the window that runs them exists; they are only ever run from it.
function context(): StepContext {
  assert(installed !== undefined, 'A step is run by a project window');
  return installed;
}

const translate: Translator = (key, params) => context().translate(key, params);

/** A recorded command brought back from its data. */
export function revivedCommand(step: StoredStep): Pick<UndoCommand, 'undo' | 'redo' | 'stored'> {
  // The pin board's own step: it holds the pin it took, which changes as it is redone.
  if (step.kind === 'pinRemoval') {
    return revivedPinRemoval(step, translate);
  }
  let current: StoredStep = step;
  const go = (direction: Direction) => async (): Promise<void> => {
    current = await runStoredStep(current, direction);
  };
  return { undo: go('undo'), redo: go('redo'), stored: () => current };
}

/** The files half of a page step brought back from its data (componentCreation.ts). */
export function revivedFiles(step: StoredStep, depth = 0): StepFiles {
  assert(depth <= LIMITS.treeDepthMax, 'A step is made of a few kinds of parts');
  if (step.kind === 'sequence') {
    return sequencedFiles(revivedFiles(step.first, depth + 1), revivedFiles(step.second, depth + 1));
  }
  if (step.kind === 'createdComponent') {
    return componentFilesOf({ ...step, checksum: toDigest(step.checksum) }, { translate, rescan: () => context().rescan() });
  }
  if (step.kind === 'movedSheets') {
    return movedStyleFiles(step.sheets, {
      read: async (path) => (await sheetCalls()).read(path),
      write: async (path, css, expected) => (await sheetCalls()).write(path, css, expected),
      changed: (rels) => translate('shell.component.sheetsChanged', { files: rels.join(', ') }),
    });
  }
  assert(step.kind === 'hunks', 'A page step carries only file work');
  const command = revivedCommand(step);
  return plainStepFiles({
    undo: async () => {
      await command.undo();
    },
    redo: async () => {
      await command.redo();
    },
    stored: command.stored,
  });
}

// The style move's own reads and writes, loaded when such a step runs.
async function sheetCalls() {
  return (await import('../state/componentStyleChoices')).sheetCalls(translate);
}

async function runStoredStep(step: StoredStep, direction: Direction, depth = 0): Promise<StoredStep> {
  assert(depth <= LIMITS.treeDepthMax, 'A step is made of a few kinds of parts');
  switch (step.kind) {
    case 'calls': {
      for (const call of step[direction]) {
        await sendStoredCall(call);
      }
      await context().rescan();
      if (step.follow !== undefined) {
        await context().follow(step.follow, direction);
      }
      return step;
    }
    case 'folded':
      return direction === 'undo'
        ? { ...step, first: await runStoredStep(step.first, direction, depth + 1) }
        : { ...step, last: await runStoredStep(step.last, direction, depth + 1) };
    case 'propertyBatch': {
      const reverted = await revertComponentProperties(step.token);
      if (!reverted.ok) {
        throw new Error(propertyErrorTextFor(reverted.error, translate));
      }
      await context().completePropertySave();
      return { ...step, token: reverted.value.undo };
    }
    case 'sourceText': {
      const [from, to] = direction === 'undo' ? [step.after, step.before] : [step.before, step.after];
      if ((await readText(step.projectPath, step.rel)) !== from) {
        throw new Error(`${step.rel} changed on disk`);
      }
      await writeText(step.projectPath, step.rel, to);
      return step;
    }
    case 'componentRemoval':
    case 'componentDuplicate': {
      const next = await runComponentStep(step, direction);
      await context().rescan();
      return next;
    }
    case 'hunks':
      return runHunks(step);
    case 'breakpoints': {
      if (step.journalId !== undefined) {
        await restoreBreakpointSyncRequest(step.projectPath, step.journalId, direction);
      }
      const config = parseBreakpointsSource(direction === 'undo' ? step.before : step.after);
      if (!config.ok) {
        throw new Error(config.error.message);
      }
      const saved = await breakpointsStore(step.projectPath).save(config.value);
      if (!saved.ok) {
        throw new Error(saved.error.message);
      }
      return step;
    }
    case 'contentField': {
      const [from, to] = direction === 'undo' ? [step.after, step.before] : [step.before, step.after];
      await changeContentField(step.projectPath, step, from, to);
      return step;
    }
    case 'dynamicData':
      await runDynamicData(step, direction);
      return step;
    case 'sequence':
    case 'createdComponent':
    case 'movedSheets':
    case 'pinRemoval':
      throw new Error(`A ${step.kind} step is revived whole, not run here`);
    default: {
      const exhaustive: never = step;
      return exhaustive;
    }
  }
}

async function runComponentStep(
  step: Extract<StoredStep, { readonly kind: 'componentRemoval' | 'componentDuplicate' }>,
  direction: Direction,
): Promise<StoredStep> {
  const { target } = parseIpcPayload('component:remove', { projectPath: step.projectPath, target: step.target, uses: 'remove' });
  if (step.kind === 'componentRemoval') {
    if (direction === 'undo') {
      const restored = await restoreRemovedProjectComponent(step.token);
      if (!restored.ok) {
        throw new Error(restored.error.message);
      }
      return step;
    }
    const removed = await removeProjectComponent(step.projectPath, target, 'remove');
    if (!removed.ok) {
      throw new Error(removed.error.message);
    }
    return { ...step, token: removed.value.undo };
  }
  if (direction === 'undo') {
    const copy = parseIpcPayload('component:remove', { projectPath: step.projectPath, target: step.copy, uses: 'refuse' }).target;
    const removed = await removeProjectComponent(step.projectPath, copy, 'refuse');
    if (!removed.ok) {
      throw new Error(removed.error.message);
    }
    return step;
  }
  const again = await duplicateProjectComponent(step.projectPath, target);
  if (!again.ok) {
    throw new Error(again.error.message);
  }
  return { ...step, copy: { kind: again.value.kind, path: again.value.path } };
}

// An audit fix's writes to files other than the open page: reverted as page writes are, newest first, each against the
// checksum it came back with, so a file changed since is refused. What comes back is the step in the other direction.
async function runHunks(step: Extract<StoredStep, { readonly kind: 'hunks' }>): Promise<StoredStep> {
  const { stepWork } = await import('../../features/audits/auditFixes');
  const work = stepWork(
    step.files.map((file) => ({
      path: file.path,
      applied: file.applied.map((write) => ({ checksum: toDigest(write.checksum), inverse: parseInverse(write.inverse) })),
    })),
    { send: (request) => editProjectPage({ ...request, pagePath: toFilePath(request.pagePath) }) },
  );
  await work.undo();
  return work.stored();
}

async function runDynamicData(step: Extract<StoredStep, { readonly kind: 'dynamicData' }>, direction: Direction): Promise<void> {
  const pointerOf = (input: unknown): (string | number)[] => {
    assert(Array.isArray(input), 'A dynamic step names a place in its file');
    return input.map((part) => {
      assert(typeof part === 'string' || typeof part === 'number', 'A place is named by keys and indexes');
      return part;
    });
  };
  const edits = direction === 'undo' ? step.undo : step.redo;
  assert(Array.isArray(edits), 'A dynamic step holds its edits');
  const written = await rewrite(
    {
      read: async (rel) => {
        const read = await readCms(step.projectPath, rel);
        return read.ok ? { ok: true, value: read.value.data } : read;
      },
      write: (rel, value) => writeCms(step.projectPath, rel, value),
    },
    { rel: step.rel, origin: { pointer: pointerOf(step.pointer) } },
    edits.map((edit: unknown) => {
      const parsed = data(edit);
      assert(typeof parsed === 'object', 'An edit is an object');
      assert(parsed !== null, 'An edit is not null');
      assert(!Array.isArray(parsed), 'An edit is not a list');
      return { pointer: pointerOf(parsed['pointer']), value: parsed['value'] };
    }),
  );
  if (!written.ok) {
    throw new Error(translate('props.dynamic.writeFailed', { name: step.name, file: step.file, reason: written.error }));
  }
}
