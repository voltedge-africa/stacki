// What the start screen asks on its own passes its payload as it is (typed by the contract, checked by the server):
// reading the parsers for it would cost every start (src/ipc/payloads.ts).
import type { IpcResults } from '../../../shared/ipc/ipcResults';
import type { Parser } from '../../../shared/core/boundary';
import { boolean, count, list, optional, pathText, record, text } from '../../../shared/core/boundary';
import { parsedPayload } from '../../ipc/payloads';
import type { Result } from '../../../shared/core/result';
import type { CreatePackageManager } from '../../../shared/properties/packageManager';
import type { CreateFormatter } from '../../../shared/properties/formatting/formatterRegistry';
import { parseAstroCopyCheck, parseAstroCopyReply, parseSiteFolderChoice, type AstroCopyRequest } from '../../../shared/ipc/astroCopy';
import { parseFolderOpenChoice, parseFolderOpenChoices, type FolderOpenChoice } from '../../../shared/ipc/folderOpen';
import { failureOf } from '../../lib/cleanError';

export type RecentProject = IpcResults['recents:list'][number];
export type ParentDialog = { readonly canceled: true } | { readonly canceled: false; readonly parentPath: string };
export type ProjectTemplate = 'basics' | 'blog' | 'starlight' | 'minimal';

export interface AstroProjectOptions {
  readonly parentPath: string;
  readonly name: string;
  readonly template: ProjectTemplate;
  readonly install: boolean;
  readonly git: boolean;
  readonly ai: boolean;
  readonly packageManager: CreatePackageManager;
  readonly formatter: CreateFormatter;
}

export function parseRecentProjects(input: unknown): readonly RecentProject[] {
  const projects = list(parseRecentProject)(input);
  const paths = new Set(projects.map((project) => project.path));
  if (paths.size !== projects.length) {
    throw new Error('Recent projects: duplicate path');
  }
  return projects;
}

export function parseRefreshThumb(input: unknown): IpcResults['recents:refreshThumb'] {
  const value = record(input);
  const common = {
    thumb: optional(text)(value['thumb']),
    stale: boolean(value['stale']),
  };
  if (boolean(value['ok'])) {
    return { ok: true, ...common };
  }
  return { ok: false, error: text(value['error']), ...common };
}

export function parseParentDialog(input: unknown): ParentDialog {
  const value = record(input);
  if (boolean(value['canceled'])) {
    return { canceled: true };
  }
  return { canceled: false, parentPath: pathText(value['parentPath']) };
}

export function listRecentProjects() {
  return welcomeRequest(parseRecentProjects, () => window.avb.listRecents(undefined));
}

export function refreshRecentThumbnail(projectPath: string) {
  return welcomeRequest(parseRefreshThumb, () => window.avb.refreshThumb(projectPath));
}

export function removeRecentProject(projectPath: string) {
  return welcomeRequest(parseSuccess, async () => window.avb.removeRecent(await parsedPayload('recents:remove', projectPath)));
}

/** "Open from folder": the folder the person picks, and whether it is an Astro project, a plain website or neither. */
export function chooseSiteFolder() {
  return welcomeRequest(parseSiteFolderChoice, async () => window.avb.openSiteDialog(await parsedPayload('project:openSiteDialog', undefined)));
}

/** A folder dropped on the window: what main finds at `folderPath`, which came from the drag and is checked there. */
export function inspectFolder(folderPath: string) {
  return welcomeRequest(parseFolderOpenChoice, async () => window.avb.inspectFolder(await parsedPayload('project:inspectFolder', folderPath)));
}

/** The folders the app's icon or the command line handed over before the window listened; main sends later ones itself. */
export function takeOpenedFolders() {
  return welcomeRequest(parseFolderOpenChoices, () => window.avb.takeOpenedFolders(undefined));
}

/** A folder the app's icon or a second launch handed over while the window listens. */
export function subscribeOpenedFolders(receive: (choice: FolderOpenChoice) => void): () => void {
  return window.avb.onFolderOpened((input) => receive(parseFolderOpenChoice(input)));
}

/** Whether an Astro copy may go at `request`: the dialog's live check of its name and location. */
export function checkAstroCopy(request: AstroCopyRequest) {
  return welcomeRequest(parseAstroCopyCheck, async () => window.avb.checkAstroCopy(await parsedPayload('project:checkAstroCopy', request)));
}

/** Makes the Astro copy, installs it and starts its history; the log streams on `create:log`. */
export function createAstroCopy(request: AstroCopyRequest) {
  return welcomeRequest(parseAstroCopyReply, async () => window.avb.createAstroCopy(await parsedPayload('project:createAstroCopy', request)));
}

export function chooseStarterParent() {
  return welcomeRequest(parseParentDialog, async () => window.avb.parentDialog(await parsedPayload('project:parentDialog', undefined)));
}

export function createStarterProject(
  parentPath: string,
  name: string,
  choices: { readonly packageManager: CreatePackageManager; readonly formatter: CreateFormatter },
) {
  return welcomeRequest(parseStarterResult, async () =>
    window.avb.createStarter(
      await parsedPayload('project:createStarter', {
        starter: 'lumos',
        parentPath,
        name,
        packageManager: choices.packageManager,
        formatter: choices.formatter,
      }),
    ),
  );
}

export function createAstroProject(options: AstroProjectOptions) {
  return welcomeRequest(parseAstroResult, async () =>
    window.avb.createAstroProject(
      await parsedPayload('project:createAstro', {
        parentPath: options.parentPath,
        name: options.name,
        template: options.template,
        install: options.install,
        git: options.git,
        ai: options.ai,
        packageManager: options.packageManager,
        formatter: options.formatter,
      }),
    ),
  );
}

export function subscribeCreateLog(append: (chunk: string) => void): () => void {
  return window.avb.onCreateLog((input) => append(text(input)));
}

function parseRecentProject(input: unknown): RecentProject {
  const value = record(input);
  return {
    thumb: optional(text)(value['thumb']),
    stale: boolean(value['stale']),
    canRefresh: boolean(value['canRefresh']),
    path: pathText(value['path']),
    name: text(value['name']),
    openedAt: count(value['openedAt']),
  };
}

function parseSuccess(input: unknown): { readonly ok: true } {
  if (!boolean(record(input)['ok'])) {
    throw new Error('Welcome operation: expected success');
  }
  return { ok: true };
}

function parseStarterResult(input: unknown): IpcResults['project:createStarter'] {
  const value = record(input);
  return { ok: boolean(value['ok']), projectPath: pathText(value['projectPath']) };
}

function parseAstroResult(input: unknown): IpcResults['project:createAstro'] {
  const value = record(input);
  if (!boolean(value['ok'])) {
    throw new Error('Create Astro project: expected success');
  }
  return {
    ok: true,
    installed: boolean(value['installed']),
    projectPath: pathText(value['projectPath']),
  };
}

async function welcomeRequest<Value>(parse: Parser<Value>, invoke: () => Promise<unknown>): Promise<Result<Value, string>> {
  let response: unknown;
  try {
    response = await invoke();
  } catch (error: unknown) {
    return failureOf(error);
  }
  return { ok: true, value: parse(response) };
}
