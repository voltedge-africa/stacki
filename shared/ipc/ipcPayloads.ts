import {
  parseSeoChangeRequest,
  parseSeoReadRequest,
  parseSeoRevertRequest,
  parseSeoSaveRequest,
  parseSeoSetupRequest,
  parseSeoSourceRequest,
} from '../properties/seo/seoContract';
import { parseFontInspectRequest, parseFontRevertRequest, parseFontSetupRequest } from '../properties/fonts/fontsContract';
import { parseFontChangeRequest, parseFontFileSampleRequest, parseFontRecoverRequest, parseFontSampleRequest } from '../properties/fonts/fontChanges';
import { parseOnlinePreviewRequest } from '../properties/fonts/fontCatalog';
import { parseCatalogRequest } from '../properties/fonts/fontProviderRequests';
import { parseFontCapabilitiesRequest } from '../properties/fonts/fontCapabilities';
import { parseLiteralEditRequest, parseTraceRequest, parseTraceRevertRequest } from '../properties/settingTrace/settingTraceContract';
import { parseRedirectsChangeRequest, parseRedirectsRevertRequest, parseRedirectsSaveRequest } from '../properties/redirects/redirectsContract';
import { parseConfigChangeRequest, parseConfigRevertRequest, parseConfigSaveRequest } from '../properties/configOptions/configOptionsContract';
import {
  parsePackagesChangeRequest,
  parsePackagesConsentRequest,
  parsePackagesDetailsRequest,
  parsePackagesFlagsRequest,
  parsePackagesSearchRequest,
  parsePackagesStartRequest,
} from '../properties/packages/packagesContract';
import { parseGeneratedRequest } from '../properties/seo/seoGenerated';
import { parseCodeFormatRequest, parseCodeIntelRequest } from './codeIntel';
import { parseDeepLinkAnswerRequest, parseProjectOpenLinkRequest } from './deepLinkChannel';
import { parsePasteImageUse, parsePasteImportImages } from '../properties/pasteImport';
import { FILE_EXPLORER_PAYLOADS } from './fileExplorer';
import { FORMATTING_PAYLOADS } from './formattingChannels';
import { LINT_AUDITS_PAYLOADS } from './lintAuditsChannels';
import { HOST_ASK_PAYLOADS } from './hostAsks';
import { DESIGN_SESSION_PAYLOADS } from './designSession'; // Design mode (experimental): docs/design-mode/REMOVE.md
import { parseLocaleSet } from './localeChannel';
import { parseMergeResolution } from './mergeResolution';
import { parseAccountRequest } from './publishAccount';
import { parseSyncApply, parseSyncRestore, parseSyncScan, parseUsageRequest } from '../properties/breakpointSyncPlan';
import { parseCmsCheckRequest, parseCmsConnectionDraft, parseConnectionId, parseSanityLoginRequest } from '../properties/cmsConnections';
import { parseConstantEdit } from '../properties/cmsConstants';
import {
  parseRemoteCollectionName,
  parseRemoteColumns,
  parseRemoteConnection,
  parseRemoteDocumentId,
  parseRemoteIds,
  parseRemoteMove,
  parseRemoteWrite,
  parseRemoteTypes,
  parseRemoteAssetKind,
  parseRemoteDocumentAction,
  parseRemoteRevisionId,
} from '../properties/cmsRemote';
import { parseVideoLinkURL } from '../properties/linkPreview';
import { parseMediaAccountConnect, parseMediaAccountKey } from '../properties/mediaAccounts';
import { parseAppId, parseAppVersion, parseGitHubSource, parseReleaseTag, parseStagedToken } from '../properties/apps';
import { parseAppFolderName } from '../properties/appFolders';
import { parseGitHubLogin } from '../properties/projectRoles';
import {
  parseAppRepositoryRef,
  parseAppScanTarget,
  parseAppShareRequest,
  parseMarketplaceSubmission,
  parseSharedReleaseSource,
} from '../properties/appPublish';
import { parseAppSettingValuesReply } from '../properties/appSettings';
import { parseAppFileOperation, type AppFileOperation } from '../properties/appFiles';
import { parseAuthProviderId } from '../properties/appAuth';
import { parseAppNetRequest, parseAppNetStreamOperation } from '../properties/appNet';
import { parseAppStorageKey, parseAppStorageScope, parseAppStorageValue, parseAppStorageWriter } from '../properties/appStorage';
import {
  parseMediaConnectionDraft,
  parseMediaConnectionId,
  parseMediaFolder,
  parseMediaName,
  parseMediaOrder,
  parseVideoTitle,
} from '../properties/mediaHosting';
import { parseSecretReadIndex, parseSecretsChange, parseSecretsFileName, parseSecretsIgnorableFile, parseSecretsRevision } from '../properties/secrets';
import { parseMcpChange, parseMcpCodexChange, parseMcpRevision, parseMcpServerName, parseMcpTextInput } from '../properties/mcp';
import {
  parseConnectionKeyCopy,
  parseDataSampleRequest,
  parseDataSource,
  parseEnvPayloadName,
  parsePageTemplateDraft,
  parseSecretValue,
} from '../properties/pageTemplate';
import { parsePageSettingsDirection, parsePageSettingsRequest } from '../properties/pageSettings';
import { parsePageBulkRemoveRequest } from '../properties/pageBulkRemove';
import { renamePath } from '../properties/pageRename';
import { parseRenderingAdapter, parseRenderingMode } from '../properties/pageRendering';
import { parseHostingApplyRequest, parseHostingChange } from '../properties/siteHosting';
import { parseIntegrationApplyRequest, parseIntegrationEdit } from '../properties/siteIntegrations';
import { parseAstroRemoteEdit, parseAstroRemoteRead } from '../properties/astroContent';
import { parseStudioAuth } from './studioAuth';
import { parseRepositoryRequest } from '../ipc/publishRepository';
import { parseDevNetworkRequest } from './devNetwork';
import { parseDevRestartRequest } from './devServerControl';
import { parseAstroCopyRequest } from './astroCopy';
import { parseCanvasCreate, defaultsCanvasFile } from '../properties/defaultsCanvas';
import { parseDiscoveryRequest } from '../properties/publishDiscovery';
import { parseWorkerSetupRequest } from '../properties/publishWorkerSetup';
import { parseNetlifySiteRequest } from '../properties/publishNetlify';
import { parsePublishCommitMessage } from '../properties/publishConfig';
import { parsePublishRunId } from '../properties/publishState';
import { parsePublishRequestTarget } from '../properties/publishDestinations';
import { parseCustomPublishRequest } from '../properties/publishDeployLink';
import { metadataKind, parseMetadataWrite } from '../properties/projectMetadata';
import { parseInstructionFilePath, parseInstructionPath } from '../properties/instructions';
import { parseComponentOpTarget, parseComponentUses } from '../properties/componentOps';
import { parseComponentRenameRequest, parseRenameDirection } from '../properties/componentRename';
import { parseComponentSubfolder } from '../properties/componentNaming';
import { parseClassUsageNames } from '../properties/classUsage';
import { parseStyleMoveJournal, parseStyleMoveTarget } from '../properties/styleMoveJournal';
import { parseGitHubLoginQuery } from '../properties/projectRoles';
import { parseSelectorFileChanges, parseSelectorFileDigests, parseSelectorIds } from '../properties/selectorUsage';
import { parseCreatePackageManager } from '../properties/packageManager';
import { parseCreateFormatter } from '../properties/formatting/formatterRegistry';
import { parseImageFormat, parseImagePath } from './assetConversion';
import { parseGitHubRepository } from './githubRepository';
import { parseCommitDiffRequest } from './gitCommitDiff';
import { parseCommitAvatarRequest } from './commitAvatars';
import { parsePreferenceName } from './preferences';
import { parseStudioSource } from './studioSetup';
import { parseStudioRequestId } from './studioProgress';
import { parseUpdateAction } from './updateState';
import { parsePropertyChange, propertyName, propertySource } from '../properties/propertyEditing';
import { parseEdit, parseEditBatchRequest, parseEditRequest } from '../engine/editRequest';
import { parsePreviewRender } from '../page/previewToken';
import { AI_PAYLOADS } from './aiChat';
import { CLAUDE_BILLING_PAYLOADS } from './claudeBillingChannel';
import { AGENT_PAYLOADS } from './projectAgentChannels';
import { parseEmDashInstallRequest } from '../properties/emdashInstall';
import { parseModelRequest } from '../properties/voice/dictationModel';
import { parseRestRequest } from '../properties/cmsSources/rest/restSourceContract';
// Complete invoke-channel inventory. Every main-process listener receives the
// parsed shape below; payload field names retain the existing renderer protocol.
import { object, text, pathText, boolean, count, optional, nullable, list, dictionary, data, digest, record } from '../core/boundary';
import { parseGitHubSourceWire, parseGitHubStartRequest } from './githubStart';
import type { Parsed, Parser } from '../core/boundary';
import { toArray } from '../core/record';

// The files one `apps:fileStamps` batch may name: APP_RPC_LIMITS.indexFilesMax (shared/properties/appsRpc.ts).
export const APP_FILE_STAMPS_MAX = 2000;
function appFileList(input: unknown): string[] {
  const rels = list(pathText)(input);
  if (rels.length > APP_FILE_STAMPS_MAX) {
    throw new Error(`An app stamps at most ${APP_FILE_STAMPS_MAX} files at once`);
  }
  return rels;
}

// Native terminal dimensions use positive signed 16-bit coordinates on Windows.
export const TERMINAL_DIMENSION_MAX = 32_767;
function terminalDimension(input: unknown): number {
  const value = count(input);
  if (value === 0) {
    throw new Error('Terminal dimension must be positive');
  }
  if (value > TERMINAL_DIMENSION_MAX) {
    throw new Error('Terminal dimension exceeds native limit');
  }
  return value;
}

const nothing = (input: unknown): undefined => {
  if (input !== undefined) {
    throw new Error('Expected no payload');
  }
  return undefined;
};
const maybeText = optional(nullable(text));
// `cached` answers at once from what earlier searches of installed packages
// found; `search` reads the packages for anything not yet answered.
function packageSearch(input: unknown): 'cached' | 'search' {
  if (input === 'cached' || input === 'search') {
    return input;
  }
  throw new Error('Unknown package search mode');
}
// `cleanup` (the default) honours every lock; `chosen` is the user deleting one
// selector by hand, which a stylesheet or folder lock does not stop (a name
// lock still does: the row's own lock must be lifted first).
function removalReach(input: unknown): 'cleanup' | 'chosen' {
  if (input === 'cleanup' || input === 'chosen') {
    return input;
  }
  throw new Error('Unknown selector removal reach');
}
// Undo writes a cleanup's `before` text back; redo writes its `after` again.
function restoreDirection(input: unknown): 'before' | 'after' {
  if (input === 'before' || input === 'after') {
    return input;
  }
  throw new Error('Unknown restore direction');
}
// What the binding picker asks the dev server to sample from a page: one of
// its imports called as the page calls it (`await getCampusPastors()`), or the
// values the page's own last render computed, filed no earlier than `sinceMs`
// (a wall-clock time in milliseconds; 0 takes any render).
export type SampleValueSource = { readonly kind: 'call'; readonly spec: string; readonly name: string } | { readonly kind: 'scope'; readonly sinceMs: number };
export function sampleValueSource(input: unknown): SampleValueSource {
  const source = record(input);
  const kind = source['kind'];
  if (kind === 'call') {
    return { kind, spec: pathText(source['spec']), name: text(source['name']) };
  }
  if (kind === 'scope') {
    return { kind, sinceMs: count(source['sinceMs']) };
  }
  throw new Error('Unknown sample source');
}
const maybePath = optional(nullable(pathText));
// The renderer sends no target as a missing field or as `null`.
const cssTarget = (input: unknown): string | undefined => {
  if (input === undefined) {
    return undefined;
  }
  if (input === null) {
    return undefined;
  }
  return text(input);
};
const maybeFlag = optional(boolean);
// All of an import, or `{ a }` would print as `a`, a default import of something else.
const componentImport = object({
  name: optional(text),
  path: optional(text),
  quote: optional(text),
  named: maybeFlag,
  imported: optional(text),
  typeOnly: maybeFlag,
});
const strings = list(text);
const project = { projectPath: pathText };
// The Audits panel's rendered pass: a page of the project's own dev server, which
// main fetches (the renderer's origin cannot). Only a loopback http origin is
// accepted, so the channel can never be pointed at another host.
function loopbackOrigin(input: unknown): string {
  const value = text(input);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Expected a dev server URL');
  }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Expected a loopback http dev server URL');
  }
  return url.origin;
}
function routePath(input: unknown): string {
  const value = pathText(input);
  if (!value.startsWith('/') || value.startsWith('//') || value.length > 2_048) {
    throw new Error('Expected a site-relative route');
  }
  return value;
}

// An app's file operation: its paths are checked against the app's own refusals, so the id is read first.
/** Window pixels a canvas snapshot may cover each way: larger than any screen, so a rect past it is not one. */
export const CANVAS_SNAPSHOT_PX_MAX = 16_384;
/** The widest PNG a canvas snapshot returns (APP_RPC_LIMITS.snapshotWidthPxMax). */
export const CANVAS_SNAPSHOT_WIDTH_MAX = 800;

// A region of the editor window to photograph for `canvas.snapshot`, and the widest image to return.
function canvasSnapshotRequest(input: unknown): {
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly widthMax: number;
} {
  const value = object({ rect: object({ x: count, y: count, width: count, height: count }), widthMax: count })(input);
  const { rect } = value;
  for (const side of [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]) {
    if (side > CANVAS_SNAPSHOT_PX_MAX) {
      throw new Error('A snapshot lies within the window');
    }
  }
  if (rect.width < 1 || rect.height < 1) {
    throw new Error('A snapshot covers at least a pixel each way');
  }
  if (value.widthMax < 1 || value.widthMax > CANVAS_SNAPSHOT_WIDTH_MAX) {
    throw new Error(`A snapshot is at most ${CANVAS_SNAPSHOT_WIDTH_MAX} pixels wide`);
  }
  return value;
}

function appFileRequest(input: unknown): { readonly projectPath: string; readonly id: string; readonly operation: AppFileOperation } {
  const value = record(input);
  const id = parseAppId(value['id']);
  return { projectPath: pathText(value['projectPath']), id, operation: parseAppFileOperation(value['operation'], id) };
}
const relative = { ...project, rel: pathText };
// A folder of one saved media hosting connection (mediaHosting.ts).
const mediaFolder = { ...project, connectionId: parseMediaConnectionId, folder: parseMediaFolder };
function mediaEntry(input: unknown): 'file' | 'folder' {
  if (input === 'file' || input === 'folder') {
    return input;
  }
  throw new Error('Expected a media entry kind');
}
// Files dropped from the system onto a hosted folder, however many.
function uploadPaths(input: unknown): string[] {
  const paths = list(pathText)(input);
  if (paths.length === 0) {
    throw new Error('Expected a file to upload');
  }
  return paths;
}
const source = { ...project, fromFile: pathText, spec: text };
const named = { ...project, name: text };
const reference = { ...project, ref: text };
const branch = { ...project, branch: text };
const location = (input: unknown): string | number => (typeof input === 'number' ? count(input) : text(input));
// ContentView sends a storage locator, not the full display entry.
const entry = object({ file: pathText, locator: optional(list(location)) });
const edits = list(object({ path: list(location), value: data, rename: optional(text) }));
const cssFile = { file: pathText, selector: text };
const cssRange = { file: pathText, start: count, end: count, expect: optional(text) };
const cssMove = (input: unknown) => {
  const section = object({ ...cssFile, names: optional(strings), target: cssTarget })(input);
  return section.names === undefined
    ? object({ ...cssFile, name: text, target: cssTarget, at: optional(count) })(input)
    : object({ ...cssFile, names: strings, target: cssTarget })(input);
};

// A clipboard image can legitimately exceed the general collection limit.
// Bound bytes separately and reject out-of-range values before Buffer coerces them.
function imageBytes(input: unknown): number[] {
  const values = input instanceof Uint8Array ? input : toArray(input);
  if (!values) {
    throw new Error('Expected image bytes');
  }
  return Array.from(values, (value) => {
    const byte = count(value);
    if (byte > 255) {
      throw new Error('Expected byte in range 0..255');
    }
    return byte;
  });
}

function parsePickTarget(input: unknown): 'file' {
  if (input === 'file') {
    return input;
  }
  throw new Error('Expected pick target file');
}

/**
 * A channel's parser, made when the channel is first called. Why: this table names every channel the app has, and
 * making every parser when the table is loaded costs the start what only an open project uses (34 MB in the server,
 * measured: docs/plans/thin-client.md). Made on the first call, a parser costs nothing until its channel is used, and
 * a server built to load its modules on first use (desktop/scripts/loadOnFirstUse.mts) reads a contract's module when
 * one of its channels is called, not before.
 */
function onFirstCall<T>(make: () => Parser<T>): Parser<T> {
  let parser: Parser<T> | undefined = undefined;
  return (input) => {
    parser ??= make();
    return parser(input);
  };
}

export const IPC_PAYLOADS = {
  // The AI chat panel's channels (shared/ipc/aiChat.ts).
  ...AI_PAYLOADS,
  // Who pays for Claude in the panel: subscription, or an API key the person chose (shared/ipc/claudeBillingChannel.ts).
  ...CLAUDE_BILLING_PAYLOADS,
  // Settings > Agents (shared/ipc/projectAgentChannels.ts).
  ...AGENT_PAYLOADS,
  // The Files panel (shared/ipc/fileExplorer.ts).
  ...FILE_EXPLORER_PAYLOADS,
  // The project's formatter and Prettier's Astro support (shared/ipc/formatting.ts), beside `code:format`.
  ...FORMATTING_PAYLOADS,
  // The audits the project keeps in its own ESLint, Stylelint and Lighthouse CI (shared/ipc/lintAuditsChannels.ts).
  ...LINT_AUDITS_PAYLOADS,
  ...HOST_ASK_PAYLOADS,
  ...DESIGN_SESSION_PAYLOADS, // Design mode (experimental): docs/design-mode/REMOVE.md
  // The code editor's suggestions, hover and squiggles (shared/ipc/codeIntel.ts).
  'codeIntel:request': onFirstCall(() => parseCodeIntelRequest),
  // Formatting a file with the project's own Prettier (shared/ipc/codeIntel.ts).
  'code:format': onFirstCall(() => parseCodeFormatRequest),
  'instructions:create': onFirstCall(() => object({ ...project, file: parseInstructionFilePath, source: text })),
  'instructions:createFolder': onFirstCall(() => object({ ...project, folder: parseInstructionPath })),
  'instructions:list': onFirstCall(() => object({ ...project })),
  'instructions:read': onFirstCall(() => object({ ...project, file: parseInstructionFilePath })),
  'instructions:reveal': onFirstCall(() => object({ ...project, file: parseInstructionPath })),
  'instructions:write': onFirstCall(() => object({ ...project, file: parseInstructionFilePath, source: text, base: text })),
  'project:metadata': onFirstCall(() => object({ ...project, kind: metadataKind })),
  'project:createDefaultsCanvas': onFirstCall(() => object({ ...project, canvas: parseCanvasCreate })),
  'project:removeDefaultsCanvas': onFirstCall(() => object({ ...project, file: defaultsCanvasFile })),
  'project:writeMetadata': onFirstCall(() => object({ ...project, write: parseMetadataWrite })),
  // `target: 'file'` picks one file (Settings → Folders, CMS data files); absent picks a folder.
  'project:pickFolder': onFirstCall(() => object({ ...project, target: optional(parsePickTarget) })),
  // Who the signed-in GitHub user is, for the project's roles (shared/properties/projectRoles.ts).
  'roles:identity': onFirstCall(() => object({ ...project })),
  // The Roles tab's member picker: the typed start of a GitHub username, nothing else (shared/ipc/githubUserSearch.ts).
  'github:searchUsers': onFirstCall(() => object({ ...project, query: parseGitHubLoginQuery })),
  'studio:status': onFirstCall(() => pathText),
  'studio:install': onFirstCall(() =>
    object({
      ...project,
      source: parseStudioSource,
      requestId: parseStudioRequestId,
      // Absent means GitHub, Studio's default sign-in.
      auth: optional(parseStudioAuth),
    }),
  ),
  'studio:setAuth': onFirstCall(() => object({ ...project, auth: parseStudioAuth })),
  // The Studio box's upgrade: whether a newer Studio can replace this one, and the upgrade itself (progress echoes the request ID).
  'studio:upgrade': onFirstCall(() => object({ ...project, requestId: parseStudioRequestId })),
  'studio:upgradeCheck': onFirstCall(() => pathText),
  'studio:restore': onFirstCall(() => object({ ...project })),
  'assets:delete': onFirstCall(() => object({ ...relative })),
  'assets:dimensions': onFirstCall(() => object({ ...relative })),
  'assets:list': onFirstCall(() => pathText),
  'assets:mkdir': onFirstCall(() => object({ ...project, parentRel: pathText, name: text })),
  'assets:move': onFirstCall(() => object({ ...project, fromRel: pathText, toDirRel: pathText })),
  'assets:pickUpload': onFirstCall(() => object({ ...project, destRel: pathText })),
  'assets:readText': onFirstCall(() => object({ ...relative })),
  'assets:convert': onFirstCall(() => object({ ...project, rel: parseImagePath, format: parseImageFormat })),
  'assets:rename': onFirstCall(() => object({ ...relative, newName: text })),
  'assets:replace': onFirstCall(() => object({ ...relative })),
  'assets:importPasted': onFirstCall(() => object({ ...project, use: parsePasteImageUse, images: parsePasteImportImages })),
  'assets:upload': onFirstCall(() => object({ ...project, destRel: pathText, filePaths: optional(list(pathText)) })),
  'assets:writeText': onFirstCall(() => object({ ...relative, text })),
  'cms:assetRef': onFirstCall(() => object({ ...relative, assetRel: pathText })),
  // A data file's plain variables: read them, or add, remove or restore one (shared/properties/cmsConstants.ts).
  'cms:constants': onFirstCall(() => object({ ...relative })),
  'cms:editConstants': onFirstCall(() => object({ ...relative, edit: parseConstantEdit })),
  'cms:create': onFirstCall(() => object({ ...named })),
  'cms:delete': onFirstCall(() => object({ ...relative })),
  'cms:list': onFirstCall(() => pathText),
  'cms:meta': onFirstCall(() => pathText),
  'cms:read': onFirstCall(() => object({ ...relative })),
  'cms:setMeta': onFirstCall(() => object({ ...relative, fields: optional(nullable(dictionary(data))) })),
  'cms:usage': onFirstCall(() => object({ ...relative })),
  'cms:write': onFirstCall(() => object({ ...relative, data })),
  'component:create': onFirstCall(() =>
    object({
      ...named,
      pagePath: pathText,
      nodes: list(data),
      imports: optional(list(componentImport)),
      props: optional(list(data)),
      frontmatter: optional(object({ imports: list(componentImport), code: text })),
      // Below the first component folder; absent or '' is that folder itself (componentNaming.ts says what a folder may be).
      folder: optional(parseComponentSubfolder),
    }),
  ),
  // The Components panel's "…" menu: a copy of a component or folder, its deletion, and the undo of a deletion (componentOps.ts).
  // Renaming or moving a component: the plan's summary for the dialog, the rename itself, and its undo and redo (componentRename.ts).
  'component:planRename': onFirstCall(() => object({ ...project, request: parseComponentRenameRequest })),
  'component:rename': onFirstCall(() => object({ ...project, request: parseComponentRenameRequest })),
  'component:revertRename': onFirstCall(() => object({ token: text, direction: parseRenameDirection })),
  'component:duplicate': onFirstCall(() => object({ ...project, target: parseComponentOpTarget })),
  'component:planRemove': onFirstCall(() => object({ ...project, target: parseComponentOpTarget })),
  // `uses`: 'remove' takes every instance and import out with the file; 'refuse' (a duplicate's undo) refuses a used one.
  'component:remove': onFirstCall(() => object({ ...project, target: parseComponentOpTarget, uses: parseComponentUses })),
  'component:restoreRemoved': onFirstCall(() => object({ token: text })),
  // `folders`: the folders the creation made (its reply), each removed once empty; main removes only folders inside a component folder.
  'component:discard': onFirstCall(() => object({ ...project, path: pathText, checksum: digest, force: maybeFlag, folders: optional(list(pathText)) })),
  'component:properties': onFirstCall(() => object({ ...project, file: pathText })),
  // Undo of a property batch (step 6): the token its edit returned. Main
  // holds the inverse batch; the renderer can apply only what an edit wrote.
  'component:revertProperties': onFirstCall(() => object({ token: text })),
  'component:editProperties': onFirstCall(() =>
    object({
      ...project,
      file: pathText,
      source: propertySource,
      change: parsePropertyChange,
    }),
  ),
  // What deleting a prop would do across the site, for its confirmation; the deletion itself is `component:editProperties`.
  'component:previewPropertyRemoval': onFirstCall(() => object({ ...project, file: pathText, name: propertyName })),
  'component:usage': onFirstCall(() => object({ ...named, exclude: optional(text) })),
  // Create component's "Move styles": which files other than the page mention each class (shared/properties/classUsage.ts).
  'component:classUsage': onFirstCall(() => object({ ...project, pagePath: pathText, classes: parseClassUsageNames })),
  // The "Move styles" journal: its plan recorded before the move writes, cleared once whole, and a stopped one resolved.
  'styleMove:record': onFirstCall(() => object({ ...project, journal: parseStyleMoveJournal })),
  'styleMove:clear': onFirstCall(() => object({ ...project, id: text })),
  'styleMove:pending': onFirstCall(() => object({ ...project })),
  'styleMove:resolve': onFirstCall(() => object({ ...project, id: text, target: parseStyleMoveTarget })),
  'content:collections': onFirstCall(() => pathText),
  'content:config': onFirstCall(() => object({ ...project, force: maybeFlag })),
  'content:entries': onFirstCall(() => object({ ...named })),
  'content:rename': onFirstCall(() => object({ ...named, from: text, to: text })),
  // The CMS panel's reads and edits of content collections, as a connected CMS's (astroContent.ts).
  'content:remoteEdit': onFirstCall(() => object({ ...project, request: parseAstroRemoteEdit })),
  'content:remoteRead': onFirstCall(() => object({ ...project, request: parseAstroRemoteRead })),
  // A REST API source's own calls (Desktop only): the sample fetch and the add carry a typed key once.
  'cmsRest:request': onFirstCall(() => object({ ...project, request: parseRestRequest })),
  'content:renamePlan': onFirstCall(() => object({ ...named, from: text, to: text })),
  // `index` is a position in getCollection's own order: the picker's entry pager
  // reads `stats[2]` as the page's code would.
  'content:sampleEntry': onFirstCall(() => object({ devUrl: maybeText, name: text, id: maybeText, index: optional(count) })),
  'content:sampleValue': onFirstCall(() =>
    object({
      ...project,
      devUrl: maybeText,
      pagePath: pathText,
      source: sampleValueSource,
    }),
  ),
  'content:targets': onFirstCall(() => object({ ...named })),
  'content:validate': onFirstCall(() => object({ ...project, collection: text, data })),
  'content:writeEntry': onFirstCall(() =>
    object({
      ...project,
      entry,
      edits: optional(edits),
      body: optional(text),
      expected: optional(object({ data, body: optional(text) })),
    }),
  ),
  'css:addSection': onFirstCall(() =>
    object({
      ...project,
      ...cssFile,
      title: optional(text),
      before: cssTarget,
      at: optional(count),
    }),
  ),
  'css:addVariables': onFirstCall(() =>
    object({
      ...project,
      adds: optional(list(object({ ...cssFile, name: text, value: optional(text), after: cssTarget }))),
    }),
  ),
  'css:moveHeading': onFirstCall(() => object({ ...project, ...cssRange, selector: text, before: cssTarget })),
  'css:moveVariables': onFirstCall(() => object({ ...project, moves: optional(list(cssMove)) })),
  'css:removeSection': onFirstCall(() => object({ ...project, ...cssRange })),
  'breakpointSync:scan': onFirstCall(() => parseSyncScan),
  'breakpointSync:usage': onFirstCall(() => parseUsageRequest),
  'breakpointSync:apply': onFirstCall(() => parseSyncApply),
  'breakpointSync:restore': onFirstCall(() => parseSyncRestore),
  'css:renameVariables': onFirstCall(() => object({ ...project, renames: list(object({ from: text, to: text })) })),
  'css:setSectionTitle': onFirstCall(() => object({ ...project, ...cssRange, title: optional(text) })),
  'css:setVariable': onFirstCall(() =>
    object({
      ...project,
      file: pathText,
      valueStart: count,
      valueEnd: count,
      expect: optional(text),
      value: text,
    }),
  ),
  'css:variables': onFirstCall(() => pathText),
  'dev:diagnose': onFirstCall(() => pathText),
  'dev:inspect': onFirstCall(() => pathText),
  'dev:network': onFirstCall(() => pathText),
  'dev:probe': onFirstCall(() => pathText),
  'dev:restartServer': onFirstCall(() => parseDevRestartRequest),
  'dev:setNetwork': onFirstCall(() => parseDevNetworkRequest),
  'dev:start': onFirstCall(() => pathText),
  'dev:stop': onFirstCall(() => nothing),
  'git:allFiles': onFirstCall(() => object({ ...project })),
  'git:checkout': onFirstCall(() => object({ ...branch, create: maybeFlag, parkFirst: maybeFlag })),
  'git:commit': onFirstCall(() => object({ ...project, message: text, paths: optional(list(pathText)) })),
  'git:commitDiff': onFirstCall(() => parseCommitDiffRequest),
  'git:avatars': onFirstCall(() => parseCommitAvatarRequest),
  'git:deleteBranch': onFirstCall(() => object({ ...branch, force: maybeFlag })),
  'git:ghStatus': onFirstCall(() => pathText),
  'git:info': onFirstCall(() => pathText),
  'git:init': onFirstCall(() => pathText),
  'git:log': onFirstCall(() =>
    object({
      ...project,
      ref: optional(text),
      limit: optional(count),
      skip: optional(count),
      withFiles: optional(boolean),
    }),
  ),
  'git:merge': onFirstCall(() => object({ ...branch })),
  'git:park': onFirstCall(() => object({ ...project })),
  'git:repositories': onFirstCall(() => nothing),
  'git:clone': onFirstCall(() => object({ repository: parseGitHubRepository })),
  // Start from GitHub (shared/ipc/githubStart.ts).
  'github:startStatus': onFirstCall(() => nothing),
  'github:startRepositories': onFirstCall(() => nothing),
  'github:startInspect': onFirstCall(() => object({ source: parseGitHubSourceWire })),
  'github:startCreate': onFirstCall(() => parseGitHubStartRequest),
  // The dependency install on open (shared/ipc/dependencyInstall.ts).
  'deps:ensure': onFirstCall(() => object({ ...project })),
  'deps:retry': onFirstCall(() => object({ ...project })),
  'deps:output': onFirstCall(() => object({ ...project })),
  'git:connect': onFirstCall(() => object({ ...project, repository: parseGitHubRepository })),
  'publish:start': onFirstCall(() =>
    object({
      ...project,
      target: parsePublishRequestTarget,
      commitMessage: optional(parsePublishCommitMessage),
    }),
  ),
  'publish:state': onFirstCall(() => pathText),
  // A run is named by its id, not by a project: its project may be closed.
  'publish:stop': onFirstCall(() => object({ run: parsePublishRunId })),
  // The open project, whose own publish its title bar already shows.
  'publish:background': onFirstCall(() => maybePath),
  'publish:dismiss': onFirstCall(() => object({ run: parsePublishRunId })),
  'publish:availability': onFirstCall(() => pathText),
  'publish:siteURL': onFirstCall(() => pathText),
  'publish:repository': onFirstCall(() => object({ ...project, request: parseRepositoryRequest })),
  'publish:discover': onFirstCall(() => object({ ...project, request: parseDiscoveryRequest })),
  'publish:account': onFirstCall(() => object({ ...project, request: parseAccountRequest })),
  'publish:workerSetup': onFirstCall(() => object({ ...project, worker: parseWorkerSetupRequest })),
  'publish:netlifySite': onFirstCall(() => object({ ...project, site: parseNetlifySiteRequest })),
  'publish:custom': onFirstCall(() => object({ ...project, request: parseCustomPublishRequest })),
  'cmsConnections:list': onFirstCall(() => object({ ...project })),
  'cmsConnections:save': onFirstCall(() => object({ ...project, draft: parseCmsConnectionDraft })),
  'cmsConnections:remove': onFirstCall(() => object({ ...project, id: parseConnectionId })),
  'cmsConnections:check': onFirstCall(() => object({ ...project, request: parseCmsCheckRequest })),
  'cmsConnections:sanityLogin': onFirstCall(() => object({ ...project, request: parseSanityLoginRequest })),
  'cmsConnections:sanitySite': onFirstCall(() => object({ ...project })),
  'cmsRemote:collections': onFirstCall(() => object({ ...project, connectionId: parseRemoteConnection })),
  'cmsRemote:documents': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      collection: parseRemoteCollectionName,
      columns: optional(parseRemoteColumns),
    }),
  ),
  'cmsRemote:template': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      collection: parseRemoteCollectionName,
    }),
  ),
  'cmsRemote:document': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      id: parseRemoteDocumentId,
    }),
  ),
  'cmsRemote:create': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      collection: parseRemoteCollectionName,
    }),
  ),
  'cmsRemote:delete': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      ids: parseRemoteIds,
    }),
  ),
  'cmsRemote:move': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      move: parseRemoteMove,
    }),
  ),
  'cmsRemote:write': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      write: parseRemoteWrite,
    }),
  ),
  'cmsRemote:act': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      id: parseRemoteDocumentId,
      action: parseRemoteDocumentAction,
    }),
  ),
  'cmsRemote:history': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      id: parseRemoteDocumentId,
    }),
  ),
  'cmsRemote:restore': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      id: parseRemoteDocumentId,
      revision: parseRemoteRevisionId,
    }),
  ),
  'cmsRemote:references': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      types: parseRemoteTypes,
    }),
  ),
  'cmsRemote:upload': onFirstCall(() =>
    object({
      ...project,
      connectionId: parseRemoteConnection,
      kind: parseRemoteAssetKind,
    }),
  ),
  'cmsRemote:linkPreview': onFirstCall(() => object({ url: parseVideoLinkURL })),
  // Webstudio Apps (shared/properties/apps.ts). Install is staged, then committed once an admin confirms it.
  'apps:list': onFirstCall(() => object({ ...project })),
  'apps:pickFile': onFirstCall(() => object({ ...project })),
  'apps:stageGitHub': onFirstCall(() => object({ ...project, source: parseGitHubSource, tag: optional(parseReleaseTag) })),
  'apps:githubRepositories': onFirstCall(() => object({ ...project, account: parseGitHubLogin })),
  'apps:githubReleases': onFirstCall(() => object({ ...project, source: parseGitHubSource })),
  'apps:commit': onFirstCall(() => object({ ...project, token: parseStagedToken })),
  'apps:discard': onFirstCall(() => object({ ...project, token: parseStagedToken })),
  'apps:uninstall': onFirstCall(() => object({ ...project, id: parseAppId })),
  'apps:checkUpdates': onFirstCall(() => object({ ...project, force: maybeFlag })),
  'apps:applyUpdate': onFirstCall(() => object({ ...project, id: parseAppId })),
  // Apps added as a folder (shared/properties/appFolders.ts): the folders that do not read as an app,
  // and showing one in the file manager.
  'apps:folders': onFirstCall(() => object({ ...project })),
  'apps:revealFolder': onFirstCall(() => object({ ...project, folder: parseAppFolderName })),
  // The official marketplace (shared/properties/appMarketplace.ts): browse its index, install an approved version.
  'apps:marketplace': onFirstCall(() => object({ ...project, refresh: maybeFlag })),
  'apps:installMarketplace': onFirstCall(() => object({ ...project, id: parseAppId, version: parseAppVersion })),
  'apps:setAutoUpdate': onFirstCall(() => object({ ...project, id: parseAppId, autoUpdate: boolean })),
  // Where an installed app lives (shared/properties/appPlace.ts): its GitHub repository's visibility, read in main.
  'apps:repositoryVisibility': onFirstCall(() => object({ ...project, id: parseAppId })),
  // Sharing and publishing apps (shared/properties/appPublish.ts). Every GitHub call runs in main with the account's token.
  'apps:scanSecrets': onFirstCall(() => object({ ...project, target: parseAppScanTarget })),
  'apps:repositoryStatus': onFirstCall(() => object({ ...project, repository: parseAppRepositoryRef })),
  'apps:makePublic': onFirstCall(() => object({ ...project, repository: parseAppRepositoryRef })),
  'apps:addLicense': onFirstCall(() => object({ ...project, repository: parseAppRepositoryRef })),
  'apps:share': onFirstCall(() => object({ ...project, share: parseAppShareRequest })),
  'apps:switchSource': onFirstCall(() => object({ ...project, id: parseAppId, source: parseSharedReleaseSource })),
  'apps:checkMarketplace': onFirstCall(() => object({ ...project, repository: parseAppRepositoryRef })),
  'apps:submitMarketplace': onFirstCall(() => object({ ...project, submission: parseMarketplaceSubmission })),
  // App settings (shared/properties/appSettings.ts): main checks the values against the app's own declarations.
  'apps:readSettings': onFirstCall(() => object({ ...project, id: parseAppId })),
  'apps:writeSettings': onFirstCall(() => object({ ...project, id: parseAppId, values: parseAppSettingValuesReply })),
  // Pages and components an app reads (`page.findByAttribute`): stamped in one batch, at most the files an app may read.
  'apps:fileStamps': onFirstCall(() => object({ ...project, rels: appFileList })),
  // App storage (shared/properties/appStorage.ts) and who the person is (appsRpc.ts AppPerson). A write
  // carries the window's writer token, so the change notice tells the window its own write.
  'apps:storageGet': onFirstCall(() => object({ ...project, id: parseAppId, scope: parseAppStorageScope, key: parseAppStorageKey })),
  'apps:storageSet': onFirstCall(() =>
    object({
      ...project,
      id: parseAppId,
      scope: parseAppStorageScope,
      key: parseAppStorageKey,
      value: optional(parseAppStorageValue),
      writer: parseAppStorageWriter,
    }),
  ),
  'apps:storageKeys': onFirstCall(() => object({ ...project, id: parseAppId, scope: parseAppStorageScope })),
  'apps:storageWatch': onFirstCall(() => object({ ...project })),
  'apps:person': onFirstCall(() => object({ ...project })),
  'apps:people': onFirstCall(() => object({ ...project })),
  'apps:hostVersion': onFirstCall(() => nothing),
  // `canvas.snapshot`: main photographs this region of the sender's window (the canvas, cropped to an element).
  'apps:canvasSnapshot': onFirstCall(() => canvasSnapshotRequest),
  // Project files an app reads and writes (shared/properties/appFiles.ts): each path checked for the app that asks.
  'apps:files': onFirstCall(() => appFileRequest),
  // OAuth sign-ins (shared/properties/appAuth.ts): main runs the flow and keeps the tokens; the renderer gets an access token only.
  'apps:authConnect': onFirstCall(() => object({ ...project, id: parseAppId, provider: parseAuthProviderId })),
  'apps:authStatus': onFirstCall(() => object({ ...project, id: parseAppId })),
  'apps:authToken': onFirstCall(() => object({ ...project, id: parseAppId, provider: parseAuthProviderId })),
  'apps:authDisconnect': onFirstCall(() => object({ ...project, id: parseAppId, provider: parseAuthProviderId })),
  // A request main makes for an app (shared/properties/appNet.ts), to the hosts its manifest declares only.
  'apps:netFetch': onFirstCall(() => object({ ...project, id: parseAppId, request: parseAppNetRequest })),
  'apps:netStream': onFirstCall(() => object({ ...project, id: parseAppId, operation: parseAppNetStreamOperation })),
  'mediaHosting:connections': onFirstCall(() => object({ ...project })),
  'mediaHosting:save': onFirstCall(() => object({ ...project, draft: parseMediaConnectionDraft })),
  'mediaHosting:remove': onFirstCall(() => object({ ...project, id: parseMediaConnectionId })),
  'mediaHosting:discover': onFirstCall(() => object({ ...project, key: parseMediaAccountKey })),
  'mediaHosting:connectAccount': onFirstCall(() => object({ ...project, connect: parseMediaAccountConnect })),
  'mediaHosting:list': onFirstCall(() => object({ ...mediaFolder })),
  'mediaHosting:pickUpload': onFirstCall(() => object({ ...mediaFolder })),
  'mediaHosting:upload': onFirstCall(() => object({ ...mediaFolder, filePaths: uploadPaths })),
  'mediaHosting:createFolder': onFirstCall(() => object({ ...mediaFolder, name: parseMediaName })),
  'mediaHosting:rename': onFirstCall(() => object({ ...mediaFolder, entry: mediaEntry, from: parseMediaName, to: parseMediaName })),
  'mediaHosting:delete': onFirstCall(() => object({ ...mediaFolder, entry: mediaEntry, name: parseMediaName })),
  'mediaHosting:reorder': onFirstCall(() => object({ ...mediaFolder, order: parseMediaOrder })),
  'mediaHosting:replace': onFirstCall(() => object({ ...mediaFolder, name: parseMediaName })),
  'mediaHosting:videoUpload': onFirstCall(() => object({ ...project, connectionId: parseMediaConnectionId, title: parseVideoTitle })),
  'git:publish': onFirstCall(() => object({ ...project, repoName: text, isPrivate: boolean })),
  'git:push': onFirstCall(() => object({ ...branch })),
  'git:pull': onFirstCall(() => object({ ...branch })),
  'git:incoming': onFirstCall(() => object({ ...branch })),
  'git:resolveMerge': onFirstCall(() => object({ ...branch, choices: optional(dictionary(parseMergeResolution)) })),
  'git:restoreFile': onFirstCall(() => object({ ...reference, path: pathText })),
  'git:restoreProject': onFirstCall(() => object({ ...reference })),
  'git:status': onFirstCall(() => object({ ...project })),
  'git:unpark': onFirstCall(() => object({ ...project })),
  'git:worktrees': onFirstCall(() => object({ ...project })),
  // Dictation's on-device model (shared/properties/voice/dictationModel.ts): what is downloaded, a download the person
  // agreed to in the setup dialog, cancelling it, and removing the model. The model id is the only input: addresses,
  // hashes and the folder are fixed in main (shared/properties/voice/whisperModels.ts).
  'dictation:status': onFirstCall(() => nothing),
  'dictation:download': onFirstCall(() => parseModelRequest),
  'dictation:cancel': onFirstCall(() => parseModelRequest),
  'dictation:remove': onFirstCall(() => parseModelRequest),
  'dictation:reveal': onFirstCall(() => parseModelRequest),
  'locale:set': onFirstCall(() => parseLocaleSet),
  'microphone:openSettings': onFirstCall(() => nothing),
  'microphone:request': onFirstCall(() => nothing),
  'microphone:status': onFirstCall(() => nothing),
  'native:copy': onFirstCall(() => nothing),
  'native:paste': onFirstCall(() => nothing),
  'native:redo': onFirstCall(() => nothing),
  'native:undo': onFirstCall(() => nothing),
  'page:create': onFirstCall(() =>
    object({
      ...named,
      layout: optional(nullable(object({ name: text, path: pathText }))),
    }),
  ),
  'page:delete': onFirstCall(() => pathText),
  'pageTemplate:create': onFirstCall(() => object({ ...project, draft: parsePageTemplateDraft, devUrl: maybeText, keyCopy: optional(parseConnectionKeyCopy) })),
  'pageTemplate:plan': onFirstCall(() => object({ ...project, draft: parsePageTemplateDraft })),
  'pageTemplate:sample': onFirstCall(() => object({ ...project, request: parseDataSampleRequest })),
  'project:setEnv': onFirstCall(() => object({ ...project, name: parseEnvPayloadName, value: parseSecretValue })),
  // The Settings panel's Secrets tab (shared/properties/secrets.ts), one dev env file at a time: names listed, one value read on request, one change applied against a revision.
  'secrets:list': onFirstCall(() => object({ ...project, file: parseSecretsFileName })),
  'secrets:read': onFirstCall(() => object({ ...project, file: parseSecretsFileName, revision: parseSecretsRevision, index: parseSecretReadIndex })),
  'secrets:apply': onFirstCall(() => object({ ...project, file: parseSecretsFileName, revision: parseSecretsRevision, change: parseSecretsChange })),
  'secrets:ignore': onFirstCall(() => object({ ...project, file: parseSecretsIgnorableFile })),
  // The Settings panel's MCP tab (shared/properties/mcp.ts): the project's .mcp.json listed, read as text, one server revealed, a change or the whole text saved against a revision, and Codex's file.
  'mcp:read': onFirstCall(() => object({ ...project })),
  'mcp:readText': onFirstCall(() => object({ ...project })),
  'mcp:reveal': onFirstCall(() => object({ ...project, revision: parseMcpRevision, name: parseMcpServerName })),
  'mcp:apply': onFirstCall(() => object({ ...project, revision: parseMcpRevision, change: parseMcpChange })),
  'mcp:saveText': onFirstCall(() => object({ ...project, revision: parseMcpRevision, text: parseMcpTextInput })),
  'mcp:readCodex': onFirstCall(() => object({ ...project })),
  'mcp:revealCodex': onFirstCall(() => object({ ...project, revision: parseMcpRevision, name: parseMcpServerName })),
  'mcp:applyCodex': onFirstCall(() => object({ ...project, revision: parseMcpRevision, projectRevision: parseMcpRevision, change: parseMcpCodexChange })),
  'audit:render': onFirstCall(() => object({ ...project, devUrl: loopbackOrigin, route: routePath })),
  'audit:measure': onFirstCall(() => object({ ...project, devUrl: loopbackOrigin, route: routePath })),
  'page:dynamicPaths': onFirstCall(() => object({ ...project, pagePath: pathText, devUrl: maybeText })),
  // The component each loop item's dynamic tag renders, read from the page's live text (shared/page/dynamicComponents.ts).
  'page:dynamicComponents': onFirstCall(() => object({ ...project, pagePath: pathText, source: text, astroProps: optional(data) })),
  // What an EmDash project holds, read from its own files and database (read only).
  'emdash:project': onFirstCall(() => object({ ...project })),
  // Adding EmDash to this project: the plan (read only), the run (which names the command the person was shown) and its cancel.
  'seo:read': onFirstCall(() => object({ ...project, request: parseSeoReadRequest })),
  'seo:change': onFirstCall(() => object({ ...project, request: parseSeoChangeRequest })),
  'seo:setUp': onFirstCall(() => object({ ...project, request: parseSeoSetupRequest })),
  'seo:revert': onFirstCall(() => object({ ...project, request: parseSeoRevertRequest })),
  'seo:readSource': onFirstCall(() => object({ ...project, request: parseSeoSourceRequest })),
  'seo:saveSource': onFirstCall(() => object({ ...project, request: parseSeoSaveRequest })),
  // The Fonts screen (Settings > Fonts): describe, check dropped or chosen files, preview and make a setup, undo it.
  'fonts:read': onFirstCall(() => object({ ...project })),
  'fonts:inspect': onFirstCall(() => object({ ...project, request: parseFontInspectRequest })),
  'fonts:choose': onFirstCall(() => object({ ...project })),
  'fonts:preview': onFirstCall(() => object({ ...project, request: parseFontSetupRequest })),
  'fonts:setUp': onFirstCall(() => object({ ...project, request: parseFontSetupRequest })),
  'fonts:revert': onFirstCall(() => object({ ...project, request: parseFontRevertRequest })),
  // Changes to a font already set up (rename, weights, files, replace, remove, tag, role, move), previewed then
  // made; recovery of a change a crash left half written; the online catalog, a preview face, a font's own files.
  'fonts:previewChange': onFirstCall(() => object({ ...project, request: parseFontChangeRequest })),
  'fonts:change': onFirstCall(() => object({ ...project, request: parseFontChangeRequest })),
  'fonts:recover': onFirstCall(() => object({ ...project, request: parseFontRecoverRequest })),
  // Which provider's list (Fontsource's when none is named, as older callers send), and the project's font packages.
  'fonts:catalog': onFirstCall(() => object({ ...project, request: parseCatalogRequest })),
  'fonts:packageFonts': onFirstCall(() => object({ ...project })),
  'fonts:onlinePreview': onFirstCall(() => object({ ...project, request: parseOnlinePreviewRequest })),
  'fonts:sample': onFirstCall(() => object({ ...project, request: parseFontSampleRequest })),
  // What one configured font supports, for the card's Advanced fields.
  'fonts:capabilities': onFirstCall(() => object({ ...project, request: parseFontCapabilitiesRequest })),
  // A font file in the project that is not set up yet, drawn in itself on its row.
  'fonts:fileSample': onFirstCall(() => object({ ...project, request: parseFontFileSampleRequest })),
  // The Redirects screen (Settings > Redirects): describe the list in _redirects or astro.config, preview and make a
  // change, undo it, and the {} view's source.
  'redirects:read': onFirstCall(() => object({ ...project })),
  'redirects:preview': onFirstCall(() => object({ ...project, request: parseRedirectsChangeRequest })),
  'redirects:change': onFirstCall(() => object({ ...project, request: parseRedirectsChangeRequest })),
  'redirects:revert': onFirstCall(() => object({ ...project, request: parseRedirectsRevertRequest })),
  'redirects:readSource': onFirstCall(() => object({ ...project })),
  'redirects:saveSource': onFirstCall(() => object({ ...project, request: parseRedirectsSaveRequest })),
  // The Config screen (Settings > Config): every astro.config option the installed Astro supports, by id; the same
  // six as Site settings, with its undo and `{}` requests.
  'config:read': onFirstCall(() => object({ ...project })),
  'config:preview': onFirstCall(() => object({ ...project, request: parseConfigChangeRequest })),
  'config:change': onFirstCall(() => object({ ...project, request: parseConfigChangeRequest })),
  'config:revert': onFirstCall(() => object({ ...project, request: parseConfigRevertRequest })),
  'config:readSource': onFirstCall(() => object({ ...project })),
  'config:saveSource': onFirstCall(() => object({ ...project, request: parseConfigSaveRequest })),
  // Where a setting written as code comes from (the "Set in code" rows of Settings > Site, Config and Redirects):
  // the trace, then a change of the one literal it found, previewed, made and undone.
  'trace:read': onFirstCall(() => object({ ...project, request: parseTraceRequest })),
  'trace:preview': onFirstCall(() => object({ ...project, request: parseLiteralEditRequest })),
  'trace:change': onFirstCall(() => object({ ...project, request: parseLiteralEditRequest })),
  'trace:revert': onFirstCall(() => object({ ...project, request: parseTraceRevertRequest })),
  // The Packages screen (Settings > Packages): describe the project's packages and health, the online checks the
  // person allows, search and describe a package to add, plan one change, run it in the background, follow it and
  // stop it.
  'packages:read': onFirstCall(() => object({ ...project })),
  'packages:consent': onFirstCall(() => object({ ...project, request: parsePackagesConsentRequest })),
  'packages:check': onFirstCall(() => object({ ...project })),
  'packages:search': onFirstCall(() => object({ ...project, request: parsePackagesSearchRequest })),
  'packages:details': onFirstCall(() => object({ ...project, request: parsePackagesDetailsRequest })),
  'packages:flags': onFirstCall(() => object({ ...project, request: parsePackagesFlagsRequest })),
  'packages:plan': onFirstCall(() => object({ ...project, request: parsePackagesChangeRequest })),
  'packages:start': onFirstCall(() => object({ ...project, request: parsePackagesStartRequest })),
  'packages:job': onFirstCall(() => object({ ...project })),
  'packages:cancel': onFirstCall(() => object({ ...project })),
  // What code makes of robots.txt or the sitemap (read only), a build into a temporary folder, and its cancel.
  'seo:generated': onFirstCall(() => object({ ...project, request: parseGeneratedRequest })),
  'seo:build': onFirstCall(() => object({ ...project, request: parseGeneratedRequest })),
  'seo:cancelBuild': onFirstCall(() => object({ ...project })),
  'emdash:installPlan': onFirstCall(() => object({ ...project })),
  'emdash:install': onFirstCall(() => parseEmDashInstallRequest),
  'emdash:installCancel': onFirstCall(() => object({ ...project })),
  // The address the project's preview answers on, for the EmDash admin button.
  'emdash:adminUrl': onFirstCall(() => object({ ...project })),
  // A visual edit in the renderer's terms, authored against the checksum of
  // the page it shows; main turns it into an intent (step 6).
  'page:edit': onFirstCall(() => parseEditRequest),
  // Several edits of one gesture, planned in memory and written once.
  'page:editBatch': onFirstCall(() => parseEditBatchRequest),
  'page:importPathFor': onFirstCall(() =>
    object({
      pagePath: pathText,
      targetPath: pathText,
      projectPath: maybePath,
    }),
  ),
  'page:move': onFirstCall(() => object({ ...project, from: pathText, to: pathText })),
  // The Page settings dialog (pageSettings.ts): the plan its confirm step shows, the step itself (rename, homepage swap,
  // duplicate, delete: all files or none, one undo token), its undo and redo, and a template page's settings read back
  // and changed. Pages are named relative to src/pages.
  'page:planSettings': onFirstCall(() => object({ ...project, request: parsePageSettingsRequest })),
  'page:applySettings': onFirstCall(() => object({ ...project, request: parsePageSettingsRequest })),
  'page:revertSettings': onFirstCall(() => object({ token: text, direction: parsePageSettingsDirection })),
  // The Pages panel's Select mode (pageBulkRemove.ts): the plan its confirm shows and the deletion itself, several pages and folders as one step with one undo token.
  'page:planRemoveMany': onFirstCall(() => object({ ...project, request: parsePageBulkRemoveRequest })),
  'page:removeMany': onFirstCall(() => object({ ...project, request: parsePageBulkRemoveRequest })),
  'page:readTemplate': onFirstCall(() => object({ ...project, page: renamePath })),
  'page:retargetTemplate': onFirstCall(() => object({ ...project, page: renamePath, source: parseDataSource })),
  // A page's rendering (shared/properties/pageRendering.ts): the mode written into the page file as one undoable step, and
  // the "Add a server adapter" review (adapterPlan.ts) and its write. The adapter is planned for the site's host when
  // none is named.
  'page:setRendering': onFirstCall(() => object({ ...project, page: renamePath, mode: parseRenderingMode })),
  'page:planAdapter': onFirstCall(() => object({ ...project, page: renamePath, adapter: optional(parseRenderingAdapter) })),
  'page:addAdapter': onFirstCall(() => object({ ...project, page: renamePath, adapter: parseRenderingAdapter })),
  // Settings > Site's Hosting rows (siteHosting.ts): the host's adapter, a hosting change's review, and its write
  // (one undo step through page:revertSettings).
  'site:readHosting': onFirstCall(() => object({ ...project })),
  'site:planHosting': onFirstCall(() => object({ ...project, change: parseHostingChange })),
  'site:applyHosting': onFirstCall(() => object({ ...project, request: parseHostingApplyRequest })),
  // Settings > Site's Add-ons rows (siteIntegrations.ts): the integrations read statically, an option's or an entry's
  // edit reviewed, and its write (one undo step through page:revertSettings).
  'site:readIntegrations': onFirstCall(() => object({ ...project })),
  'site:planIntegration': onFirstCall(() => object({ ...project, edit: parseIntegrationEdit })),
  'site:applyIntegration': onFirstCall(() => object({ ...project, request: parseIntegrationApplyRequest })),
  'page:parse': onFirstCall(() => object({ pagePath: pathText, source: text })),
  // An edit request planned against `source` (the bytes at authoredChecksum)
  // and never written: reviewing an .astro page's unsaved gestures in code.
  'page:previewEdit': onFirstCall(() =>
    object({
      pagePath: pathText,
      authoredChecksum: digest,
      edit: parseEdit,
      source: text,
    }),
  ),
  'page:read': onFirstCall(() => pathText),
  'page:rebaseImport': onFirstCall(() => object({ fromPagePath: maybePath, toPagePath: maybePath, spec: text })),
  'pagefolder:create': onFirstCall(() => object({ ...project, dir: pathText })),
  'pagefolder:delete': onFirstCall(() => object({ ...project, dir: pathText })),
  'pagefolder:rename': onFirstCall(() => object({ ...project, from: pathText, to: pathText })),
  'preview:atCommit': onFirstCall(() => object({ ...reference })),
  // A canvas rendering's manifest and token, checked against the disk (step 7).
  'preview:check': onFirstCall(() => object({ ...project, render: parsePreviewRender })),
  'preview:stop': onFirstCall(() => object({ ...project })),
  'project:classes': onFirstCall(() => pathText),
  'project:close': onFirstCall(() => maybePath),
  'project:createAstro': onFirstCall(() =>
    object({
      parentPath: pathText,
      name: text,
      template: optional(text),
      install: maybeFlag,
      git: maybeFlag,
      ai: maybeFlag,
      packageManager: optional(parseCreatePackageManager),
      formatter: optional(parseCreateFormatter),
    }),
  ),
  'project:createStarter': onFirstCall(() =>
    object({
      starter: optional(text),
      parentPath: pathText,
      name: text,
      packageManager: optional(parseCreatePackageManager),
      formatter: optional(parseCreateFormatter),
    }),
  ),
  'project:injectedRoutes': onFirstCall(() => object({ ...project })),
  // The Welcome screen's "Open from folder" and the Astro copy of a plain website (shared/ipc/astroCopy.ts).
  'project:openSiteDialog': onFirstCall(() => nothing),
  'project:checkAstroCopy': onFirstCall(() => parseAstroCopyRequest),
  'project:createAstroCopy': onFirstCall(() => parseAstroCopyRequest),
  // A folder dropped on the window, and the folders the app's icon or the command line handed over (shared/ipc/folderOpen.ts).
  'project:inspectFolder': onFirstCall(() => pathText),
  'project:takeOpenedFolders': onFirstCall(() => nothing),
  // A `webstudio://` link (shared/ipc/deepLinkChannel.ts): the waiting messages, Open or Cancel for an offer main made, and the open project's own link.
  'deepLink:take': onFirstCall(() => nothing),
  'deepLink:answer': onFirstCall(() => parseDeepLinkAnswerRequest),
  'deepLink:projectLink': onFirstCall(() => parseProjectOpenLinkRequest),
  'project:parentDialog': onFirstCall(() => nothing),
  'project:pending': onFirstCall(() => nothing),
  'project:resolveImport': onFirstCall(() => object({ ...source })),
  'project:scan': onFirstCall(() => pathText),
  'recents:add': onFirstCall(() => pathText),
  'recents:list': onFirstCall(() => nothing),
  'recents:refreshThumb': onFirstCall(() => pathText),
  'recents:remove': onFirstCall(() => pathText),
  'selection:copy': onFirstCall(() => object({ ...project, keys: strings })),
  'settings:get': onFirstCall(() => nothing),
  'settings:set': onFirstCall(() => object({ setting: parsePreferenceName, enabled: boolean })),
  'shell:openExternal': onFirstCall(() => pathText),
  'src:readSymbol': onFirstCall(() => object({ ...source, name: text })),
  'src:readText': onFirstCall(() => object({ ...relative })),
  'src:resolvePath': onFirstCall(() => object({ ...source })),
  'src:writeText': onFirstCall(() => object({ ...relative, text })),
  'style:listAstroStyles': onFirstCall(() => pathText),
  'style:listFiles': onFirstCall(() => pathText),
  'style:readFile': onFirstCall(() => pathText),
  // `expected`: write only while the file still holds exactly this text (Create component's "Move styles"), checked by its actor.
  'style:writeFile': onFirstCall(() => object({ filePath: pathText, css: text, announce: maybeFlag, expected: optional(text) })),
  'style:selectorUsage': onFirstCall(() => object({ ...project, packages: optional(packageSearch) })),
  'style:removeSelectors': onFirstCall(() => object({ ...project, ids: parseSelectorIds, files: parseSelectorFileDigests, reach: optional(removalReach) })),
  'style:restoreSelectors': onFirstCall(() => object({ ...project, changes: parseSelectorFileChanges, to: restoreDirection })),
  'terminal:clipboardImage': onFirstCall(() => object({ bytes: imageBytes, mime: text })),
  'terminal:close': onFirstCall(() => object({ id: text })),
  'terminal:hold': onFirstCall(() => object({ id: text })),
  'terminal:keep': onFirstCall(() => object({ id: text, linesAboveCursor: count })),
  'terminal:show': onFirstCall(() => object({ id: text, from: optional(count) })),
  'terminal:read': onFirstCall(() => object({ id: text, from: count })),
  'terminal:state': onFirstCall(() => object({ id: text })),
  'terminal:resize': onFirstCall(() => object({ id: text, cols: terminalDimension, rows: terminalDimension })),
  'terminal:start': onFirstCall(() =>
    object({
      id: text,
      cwd: pathText,
      cols: terminalDimension,
      rows: terminalDimension,
      autoLaunch: optional(text),
    }),
  ),
  'update:act': onFirstCall(() => parseUpdateAction),
  'update:read': onFirstCall(() => nothing),
  'watch:start': onFirstCall(() => pathText),
} as const;

export type IpcChannel = keyof typeof IPC_PAYLOADS;
export type IpcPayloads = { readonly [K in IpcChannel]: Parsed<(typeof IPC_PAYLOADS)[K]> };

export function parseIpcPayload<K extends IpcChannel>(channel: K, input: unknown): IpcPayloads[K] {
  // The channel indexes the same map used to derive IpcPayloads. Each parser
  // validates its own fields; this assertion preserves that key correlation.
  return IPC_PAYLOADS[channel](input) as IpcPayloads[K];
}

// One-way `send` channels. They need no reply, so they stay out of the invoke
// inventory above, but their payloads cross the same boundary: a keystroke is
// bounded text, and an acknowledgement is a count — never NaN or negative,
// which would switch the terminal's backpressure off for good.
export const parseTerminalInput = object({ id: text, data: text });
export const parseTerminalAck = object({ id: text, count });
export type TerminalInput = Parsed<typeof parseTerminalInput>;
export type TerminalAck = Parsed<typeof parseTerminalAck>;
