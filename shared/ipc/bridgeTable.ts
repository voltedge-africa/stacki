// The bridge table: `window.avb` as data. Each method of the bridge the renderer calls (shared/ipc/preloadApi.ts,
// `PreloadBridge`) is one row here: the method's name and the channel it reaches. Both ways of carrying a call are
// built from these rows by `buildBridge`: Electron's preload (electron/preload/preloadBridge.ts, over
// `ipcRenderer`) and the page's own transport over a WebSocket (src/ipc/transport/), so the two cannot drift,
// and a channel added here exists in both at once.
//
// The types of the bridge are derived from these rows (preloadApi.ts), so a row that names a channel without a
// payload parser (shared/ipc/ipcPayloads.ts), or an event without a registry entry (shared/ipc/ipcEvents.ts), does
// not compile.
//
// Four kinds of row:
//   BRIDGE_INVOKE         method -> channel; the method takes the channel's payload and answers a promise.
//   BRIDGE_INVOKE_SHAPED  the same, for a method whose arguments are positional and become the payload's fields.
//   BRIDGE_SEND           one-way messages with no answer: keystrokes and flow-control acknowledgements.
//   BRIDGE_EVENTS         method -> the channel the server pushes on; the method subscribes and answers an unsubscribe.
// `onMenu` (the `menu:<name>` family), `platform` and `getFilePath` are not rows: the first is one method over a
// family of channels, the other two are not channels at all, and each transport supplies its own.
import type { IpcChannel, IpcPayloads } from './ipcPayloads';
import type { IpcEventChannel, MenuEventName } from './ipcEvents';

export const BRIDGE_INVOKE = {
  createDefaultsCanvas: 'project:createDefaultsCanvas',
  removeDefaultsCanvas: 'project:removeDefaultsCanvas',
  listInstructions: 'instructions:list',
  readInstruction: 'instructions:read',
  writeInstruction: 'instructions:write',
  createInstruction: 'instructions:create',
  createInstructionFolder: 'instructions:createFolder',
  revealInstruction: 'instructions:reveal',
  listAgents: 'agents:list',
  saveAgent: 'agents:save',
  deleteAgent: 'agents:delete',
  projectMetadata: 'project:metadata',
  writeProjectMetadata: 'project:writeMetadata',
  pickProjectFolder: 'project:pickFolder',
  rolesIdentity: 'roles:identity',
  githubSearchUsers: 'github:searchUsers',
  studioStatus: 'studio:status',
  installStudio: 'studio:install',
  setStudioAuth: 'studio:setAuth',
  upgradeStudio: 'studio:upgrade',
  studioUpgradeCheck: 'studio:upgradeCheck',
  restoreStudio: 'studio:restore',
  createAstroProject: 'project:createAstro',
  parentDialog: 'project:parentDialog',
  openSiteDialog: 'project:openSiteDialog',
  checkAstroCopy: 'project:checkAstroCopy',
  createAstroCopy: 'project:createAstroCopy',
  inspectFolder: 'project:inspectFolder',
  takeOpenedFolders: 'project:takeOpenedFolders',
  takeDeepLinks: 'deepLink:take',
  answerDeepLink: 'deepLink:answer',
  projectOpenLink: 'deepLink:projectLink',
  designSession: 'design:session', // Design mode (experimental): docs/design-mode/REMOVE.md
  createStarter: 'project:createStarter',
  scanProject: 'project:scan',
  listProjectClasses: 'project:classes',
  watchProject: 'watch:start',
  listAssets: 'assets:list',
  pickUploadAssets: 'assets:pickUpload',
  uploadAssets: 'assets:upload',
  importPastedImages: 'assets:importPasted',
  moveAsset: 'assets:move',
  convertAsset: 'assets:convert',
  renameAsset: 'assets:rename',
  deleteAsset: 'assets:delete',
  mkdirAssets: 'assets:mkdir',
  readAssetText: 'assets:readText',
  writeAssetText: 'assets:writeText',
  readSymbolSource: 'src:readSymbol',
  resolveSourcePath: 'src:resolvePath',
  assetDimensions: 'assets:dimensions',
  readSourceText: 'src:readText',
  writeSourceText: 'src:writeText',
  copySelection: 'selection:copy',
  listCms: 'cms:list',
  readCms: 'cms:read',
  writeCms: 'cms:write',
  createCms: 'cms:create',
  deleteCms: 'cms:delete',
  cmsUsage: 'cms:usage',
  cmsAssetRef: 'cms:assetRef',
  cmsConstants: 'cms:constants',
  editCmsConstants: 'cms:editConstants',
  resolveImport: 'project:resolveImport',
  cmsMeta: 'cms:meta',
  contentConfig: 'content:config',
  cssVariables: 'css:variables',
  setCssVariable: 'css:setVariable',
  moveCssVariables: 'css:moveVariables',
  addCssVariables: 'css:addVariables',
  renameCssVariables: 'css:renameVariables',
  scanBreakpointSync: 'breakpointSync:scan',
  scanBreakpointUsage: 'breakpointSync:usage',
  applyBreakpointSync: 'breakpointSync:apply',
  restoreBreakpointSync: 'breakpointSync:restore',
  setCssSectionTitle: 'css:setSectionTitle',
  removeCssSection: 'css:removeSection',
  addCssSection: 'css:addSection',
  moveCssHeading: 'css:moveHeading',
  contentCollections: 'content:collections',
  contentEntries: 'content:entries',
  writeContentEntry: 'content:writeEntry',
  validateContentEntry: 'content:validate',
  contentTargets: 'content:targets',
  contentRenamePlan: 'content:renamePlan',
  renameContentEntry: 'content:rename',
  contentRemoteRead: 'content:remoteRead',
  contentRemoteEdit: 'content:remoteEdit',
  restSourceRequest: 'cmsRest:request',
  setCmsMeta: 'cms:setMeta',
  listRecents: 'recents:list',
  addRecent: 'recents:add',
  removeRecent: 'recents:remove',
  refreshThumb: 'recents:refreshThumb',
  readPage: 'page:read',
  parsePageSource: 'page:parse',
  editPage: 'page:edit',
  editPageBatch: 'page:editBatch',
  previewPageEdit: 'page:previewEdit',
  createPage: 'page:create',
  createPageTemplate: 'pageTemplate:create',
  planPageTemplate: 'pageTemplate:plan',
  sampleDataSource: 'pageTemplate:sample',
  setProjectEnv: 'project:setEnv',
  listSecrets: 'secrets:list',
  readSecret: 'secrets:read',
  applySecretsChange: 'secrets:apply',
  ignoreSecretsFile: 'secrets:ignore',
  readMcp: 'mcp:read',
  readMcpText: 'mcp:readText',
  revealMcpServer: 'mcp:reveal',
  applyMcpChange: 'mcp:apply',
  saveMcpText: 'mcp:saveText',
  readMcpCodex: 'mcp:readCodex',
  revealMcpCodexServer: 'mcp:revealCodex',
  applyMcpCodexChange: 'mcp:applyCodex',
  deletePage: 'page:delete',
  movePage: 'page:move',
  planPageSettings: 'page:planSettings',
  applyPageSettings: 'page:applySettings',
  revertPageSettings: 'page:revertSettings',
  planRemovePages: 'page:planRemoveMany',
  removePages: 'page:removeMany',
  readPageTemplate: 'page:readTemplate',
  retargetPageTemplate: 'page:retargetTemplate',
  setPageRendering: 'page:setRendering',
  planRenderingAdapter: 'page:planAdapter',
  addRenderingAdapter: 'page:addAdapter',
  readSiteHosting: 'site:readHosting',
  planSiteHosting: 'site:planHosting',
  applySiteHosting: 'site:applyHosting',
  readSiteIntegrations: 'site:readIntegrations',
  planSiteIntegration: 'site:planIntegration',
  applySiteIntegration: 'site:applyIntegration',
  createPageFolder: 'pagefolder:create',
  renamePageFolder: 'pagefolder:rename',
  deletePageFolder: 'pagefolder:delete',
  importPathFor: 'page:importPathFor',
  rebaseImport: 'page:rebaseImport',
  createComponent: 'component:create',
  discardComponent: 'component:discard',
  duplicateComponent: 'component:duplicate',
  planComponentRename: 'component:planRename',
  renameComponent: 'component:rename',
  revertComponentRename: 'component:revertRename',
  planComponentRemoval: 'component:planRemove',
  removeComponent: 'component:remove',
  restoreRemovedComponent: 'component:restoreRemoved',
  componentProperties: 'component:properties',
  editComponentProperties: 'component:editProperties',
  revertComponentProperties: 'component:revertProperties',
  previewPropertyRemoval: 'component:previewPropertyRemoval',
  componentUsage: 'component:usage',
  componentClassUsage: 'component:classUsage',
  recordStyleMove: 'styleMove:record',
  clearStyleMove: 'styleMove:clear',
  pendingStyleMove: 'styleMove:pending',
  resolveStyleMove: 'styleMove:resolve',
  dynamicPaths: 'page:dynamicPaths',
  dynamicComponents: 'page:dynamicComponents',
  emDashProject: 'emdash:project',
  readSeo: 'seo:read',
  changeSeo: 'seo:change',
  setUpSeo: 'seo:setUp',
  revertSeo: 'seo:revert',
  readSeoSource: 'seo:readSource',
  saveSeoSource: 'seo:saveSource',
  readFonts: 'fonts:read',
  inspectFonts: 'fonts:inspect',
  chooseFonts: 'fonts:choose',
  previewFontSetup: 'fonts:preview',
  setUpFont: 'fonts:setUp',
  revertFonts: 'fonts:revert',
  previewFontChange: 'fonts:previewChange',
  changeFont: 'fonts:change',
  recoverFonts: 'fonts:recover',
  fontCatalog: 'fonts:catalog',
  fontPackages: 'fonts:packageFonts',
  previewOnlineFont: 'fonts:onlinePreview',
  fontSample: 'fonts:sample',
  fontCapabilities: 'fonts:capabilities',
  fontFileSample: 'fonts:fileSample',
  readRedirects: 'redirects:read',
  previewRedirects: 'redirects:preview',
  changeRedirects: 'redirects:change',
  revertRedirects: 'redirects:revert',
  readRedirectsSource: 'redirects:readSource',
  saveRedirectsSource: 'redirects:saveSource',
  traceSetting: 'trace:read',
  previewTracedLiteral: 'trace:preview',
  changeTracedLiteral: 'trace:change',
  revertTracedLiteral: 'trace:revert',
  readConfigOptions: 'config:read',
  previewConfigOptions: 'config:preview',
  changeConfigOptions: 'config:change',
  revertConfigOptions: 'config:revert',
  readConfigSource: 'config:readSource',
  saveConfigSource: 'config:saveSource',
  readPackages: 'packages:read',
  consentPackages: 'packages:consent',
  checkPackages: 'packages:check',
  searchPackages: 'packages:search',
  packageDetails: 'packages:details',
  packageFlags: 'packages:flags',
  planPackageChange: 'packages:plan',
  startPackageChange: 'packages:start',
  packageJob: 'packages:job',
  cancelPackageChange: 'packages:cancel',
  readSeoGenerated: 'seo:generated',
  buildSeo: 'seo:build',
  cancelSeoBuild: 'seo:cancelBuild',
  emDashInstallPlan: 'emdash:installPlan',
  emDashInstall: 'emdash:install',
  emDashInstallCancel: 'emdash:installCancel',
  emDashAdminUrl: 'emdash:adminUrl',
  injectedRoutes: 'project:injectedRoutes',
  sampleEntry: 'content:sampleEntry',
  sampleValue: 'content:sampleValue',
  renderAuditPage: 'audit:render',
  measureAuditPage: 'audit:measure',
  startDevServer: 'dev:start',
  stopDevServer: 'dev:stop',
  diagnoseDev: 'dev:diagnose',
  inspectDevPage: 'dev:inspect',
  probeDevPage: 'dev:probe',
  devNetwork: 'dev:network',
  setDevNetwork: 'dev:setNetwork',
  restartDevServer: 'dev:restartServer',
  listStyleFiles: 'style:listFiles',
  listAstroStyleFiles: 'style:listAstroStyles',
  readStyleFile: 'style:readFile',
  writeStyleFile: 'style:writeFile',
  selectorUsage: 'style:selectorUsage',
  removeSelectors: 'style:removeSelectors',
  restoreSelectors: 'style:restoreSelectors',
  gitInfo: 'git:info',
  ghStatus: 'git:ghStatus',
  gitInit: 'git:init',
  gitCheckout: 'git:checkout',
  previewAtCommit: 'preview:atCommit',
  previewStop: 'preview:stop',
  checkPreview: 'preview:check',
  gitLog: 'git:log',
  gitCommitDiff: 'git:commitDiff',
  gitAvatars: 'git:avatars',
  gitAllFiles: 'git:allFiles',
  gitStatus: 'git:status',
  gitWorktrees: 'git:worktrees',
  gitPark: 'git:park',
  gitUnpark: 'git:unpark',
  gitMerge: 'git:merge',
  gitResolveMerge: 'git:resolveMerge',
  gitDeleteBranch: 'git:deleteBranch',
  gitCommit: 'git:commit',
  gitRestoreFile: 'git:restoreFile',
  gitRestoreProject: 'git:restoreProject',
  gitPush: 'git:push',
  gitPull: 'git:pull',
  gitIncoming: 'git:incoming',
  gitRepositories: 'git:repositories',
  gitClone: 'git:clone',
  gitConnect: 'git:connect',
  githubStartStatus: 'github:startStatus',
  githubStartRepositories: 'github:startRepositories',
  githubStartInspect: 'github:startInspect',
  githubStartCreate: 'github:startCreate',
  ensureDependencies: 'deps:ensure',
  retryDependencies: 'deps:retry',
  dependencyOutput: 'deps:output',
  publishStart: 'publish:start',
  publishState: 'publish:state',
  publishStop: 'publish:stop',
  publishBackground: 'publish:background',
  publishDismiss: 'publish:dismiss',
  publishAvailability: 'publish:availability',
  publishedSiteURL: 'publish:siteURL',
  publishingRepositories: 'publish:repository',
  discoverPublishing: 'publish:discover',
  publishingAccount: 'publish:account',
  setUpPublishWorker: 'publish:workerSetup',
  createNetlifySite: 'publish:netlifySite',
  publishingCustomHost: 'publish:custom',
  cmsConnections: 'cmsConnections:list',
  saveCmsConnection: 'cmsConnections:save',
  removeCmsConnection: 'cmsConnections:remove',
  checkCmsConnection: 'cmsConnections:check',
  sanityLogin: 'cmsConnections:sanityLogin',
  sanitySite: 'cmsConnections:sanitySite',
  remoteCollections: 'cmsRemote:collections',
  remoteDocuments: 'cmsRemote:documents',
  remoteDocument: 'cmsRemote:document',
  remoteTemplate: 'cmsRemote:template',
  writeRemoteDocument: 'cmsRemote:write',
  remoteReferenceOptions: 'cmsRemote:references',
  actOnRemoteDocument: 'cmsRemote:act',
  remoteHistory: 'cmsRemote:history',
  restoreRemoteRevision: 'cmsRemote:restore',
  uploadRemoteAsset: 'cmsRemote:upload',
  linkPreview: 'cmsRemote:linkPreview',
  createRemoteDocument: 'cmsRemote:create',
  deleteRemoteDocuments: 'cmsRemote:delete',
  moveRemoteDocument: 'cmsRemote:move',
  listApps: 'apps:list',
  pickAppFile: 'apps:pickFile',
  stageGitHubApp: 'apps:stageGitHub',
  appRepositories: 'apps:githubRepositories',
  appReleases: 'apps:githubReleases',
  commitApp: 'apps:commit',
  discardApp: 'apps:discard',
  uninstallApp: 'apps:uninstall',
  checkAppUpdates: 'apps:checkUpdates',
  applyAppUpdate: 'apps:applyUpdate',
  appFolders: 'apps:folders',
  revealAppFolder: 'apps:revealFolder',
  appMarketplace: 'apps:marketplace',
  installMarketplaceApp: 'apps:installMarketplace',
  setAppAutoUpdate: 'apps:setAutoUpdate',
  appRepositoryVisibility: 'apps:repositoryVisibility',
  scanAppSecrets: 'apps:scanSecrets',
  appRepositoryStatus: 'apps:repositoryStatus',
  makeAppRepositoryPublic: 'apps:makePublic',
  addAppLicense: 'apps:addLicense',
  shareApp: 'apps:share',
  switchAppSource: 'apps:switchSource',
  checkMarketplaceApp: 'apps:checkMarketplace',
  submitMarketplaceApp: 'apps:submitMarketplace',
  readAppSettings: 'apps:readSettings',
  writeAppSettings: 'apps:writeSettings',
  appFileStamps: 'apps:fileStamps',
  appStorageGet: 'apps:storageGet',
  appStorageSet: 'apps:storageSet',
  appStorageKeys: 'apps:storageKeys',
  watchAppStorage: 'apps:storageWatch',
  appPerson: 'apps:person',
  appPeople: 'apps:people',
  appHostVersion: 'apps:hostVersion',
  appCanvasSnapshot: 'apps:canvasSnapshot',
  appFiles: 'apps:files',
  connectAppAuth: 'apps:authConnect',
  appAuthStatus: 'apps:authStatus',
  appAuthToken: 'apps:authToken',
  disconnectAppAuth: 'apps:authDisconnect',
  appNetFetch: 'apps:netFetch',
  appNetStream: 'apps:netStream',
  mediaConnections: 'mediaHosting:connections',
  saveMediaConnection: 'mediaHosting:save',
  removeMediaConnection: 'mediaHosting:remove',
  discoverMediaAccounts: 'mediaHosting:discover',
  connectMediaAccount: 'mediaHosting:connectAccount',
  listHostedMedia: 'mediaHosting:list',
  startVideoUpload: 'mediaHosting:videoUpload',
  pickUploadHostedMedia: 'mediaHosting:pickUpload',
  uploadHostedMedia: 'mediaHosting:upload',
  createHostedFolder: 'mediaHosting:createFolder',
  renameHostedMedia: 'mediaHosting:rename',
  deleteHostedMedia: 'mediaHosting:delete',
  reorderHostedMedia: 'mediaHosting:reorder',
  replaceHostedMedia: 'mediaHosting:replace',
  replaceAsset: 'assets:replace',
  gitPublish: 'git:publish',
  openExternal: 'shell:openExternal',
  pendingProject: 'project:pending',
  closeProject: 'project:close',
  aiAgents: 'ai:agents',
  aiInstallAgent: 'ai:installAgent',
  aiTrust: 'ai:trust',
  aiPrewarm: 'ai:prewarm',
  aiChats: 'ai:chats',
  aiChatCreate: 'ai:chatCreate',
  aiChatUpdate: 'ai:chatUpdate',
  aiChatDelete: 'ai:chatDelete',
  aiChatRead: 'ai:chatRead',
  aiChatImage: 'ai:chatImage',
  aiPrompt: 'ai:prompt',
  aiSteer: 'ai:steer',
  aiCompact: 'ai:compact',
  aiPinsRead: 'ai:pinsRead',
  aiPinsWrite: 'ai:pinsWrite',
  aiAutoCompactGet: 'ai:autoCompactGet',
  aiAutoCompactSet: 'ai:autoCompactSet',
  aiChatFork: 'ai:chatFork',
  aiExternalSessions: 'ai:externalSessions',
  aiChatImport: 'ai:chatImport',
  aiChatMove: 'ai:chatMove',
  aiSections: 'ai:sections',
  aiDiff: 'ai:diff',
  aiMentions: 'ai:mentions',
  aiScreenshot: 'ai:screenshot',
  aiRecord: 'ai:record',
  aiCancel: 'ai:cancel',
  aiElicitation: 'ai:elicitation',
  aiChatCatchUp: 'ai:chatCatchUp',
  aiPermission: 'ai:permission',
  aiSetOption: 'ai:setOption',
  aiRemember: 'ai:remember',
  aiReview: 'ai:review',
  aiSetup: 'ai:setup',
  aiMcpAuth: 'ai:mcpAuth',
  aiBilling: 'ai:billing',
  answerHostAsk: 'host:answer',
  runHostCommand: 'host:command',
  copyOnHost: 'host:copy',
  listFolder: 'folders:list',
  folderPlaces: 'folders:places',
  createFolder: 'folders:create',
  findDroppedFolder: 'folders:find',
  keepUploadedFolder: 'folders:keep',
  projectFileOf: 'folders:projectFile',
  releaseUploads: 'folders:release',
  keepPreferences: 'preferences:keep',
  keepRestRecord: 'rest:keep',
  takeRestRecord: 'rest:take',
  startTerminal: 'terminal:start',
  resizeTerminal: 'terminal:resize',
  closeTerminal: 'terminal:close',
  holdTerminal: 'terminal:hold',
  keepTerminal: 'terminal:keep',
  showTerminal: 'terminal:show',
  readTerminal: 'terminal:read',
  terminalState: 'terminal:state',
  settings: 'settings:get',
  setPreference: 'settings:set',
  setLocale: 'locale:set',
  readUpdateState: 'update:read',
  actOnUpdate: 'update:act',
  dictationStatus: 'dictation:status',
  dictationDownload: 'dictation:download',
  dictationCancel: 'dictation:cancel',
  dictationRemove: 'dictation:remove',
  dictationReveal: 'dictation:reveal',
  microphoneOpenSettings: 'microphone:openSettings',
  microphoneRequest: 'microphone:request',
  microphoneStatus: 'microphone:status',
  nativeCopy: 'native:copy',
  nativePaste: 'native:paste',
  nativeUndo: 'native:undo',
  nativeRedo: 'native:redo',
  codeIntel: 'codeIntel:request',
  codeFormat: 'code:format',
  listFiles: 'files:list',
  readFile: 'files:read',
  writeFile: 'files:write',
  createFileEntry: 'files:create',
  renameFileEntry: 'files:rename',
  transferFileEntries: 'files:transfer',
  trashFileEntries: 'files:trash',
  importFileEntries: 'files:import',
  revealFileEntry: 'files:reveal',
  findFiles: 'files:find',
  watchFiles: 'files:watch',
  fileGitStatus: 'files:gitStatus',
  fileCommittedText: 'files:committedText',
  guardFilesClose: 'files:guardClose',
  allowFilesClose: 'files:allowClose',
  formatInfo: 'format:info',
  addAstroSupport: 'format:addAstroSupport',
  lintAuditsStatus: 'lintAudits:status',
  runLintAudits: 'lintAudits:run',
  cancelLintAudits: 'lintAudits:cancel',
  planLintAudits: 'lintAudits:plan',
  applyLintAudits: 'lintAudits:apply',
  revertLintAudits: 'lintAudits:revert',
} as const satisfies Readonly<Record<string, IpcChannel>>;

/** Methods whose positional arguments become the payload: `payload` is how. */
export const BRIDGE_INVOKE_SHAPED = {
  terminalClipboardImage: { channel: 'terminal:clipboardImage', payload: (bytes: Uint8Array, mime: string) => ({ bytes, mime }) },
} as const satisfies Readonly<Record<string, ShapedRow<IpcChannel>>>;

/**
 * One-way messages. They are frequent and need no answer, so they do not pay for a round trip; their payloads are
 * parsed where they arrive (shared/ipc/ipcPayloads.ts `parseTerminalInput`, `parseTerminalAck`; shared/ipc/aiChat.ts `parseAiAck`).
 */
export const BRIDGE_SEND = {
  terminalInput: { channel: 'terminal:input', payload: (id: string, data: string) => ({ id, data }) },
  terminalAck: { channel: 'terminal:ack', payload: (id: string, count: number) => ({ id, count }) },
  /** The AI panel applied this many pushed event characters (shared/ipc/aiChat.ts AiAck). */
  aiAck: { channel: 'ai:ack', payload: (chars: number) => ({ chars }) },
} as const satisfies Readonly<Record<string, ShapedRow<string>>>;

/** The channels a page may send on without an answer. A server refuses any other. */
export const SEND_CHANNELS = [
  'terminal:input',
  'terminal:ack',
  'ai:ack',
] as const satisfies readonly (typeof BRIDGE_SEND)[keyof typeof BRIDGE_SEND]['channel'][];
export type SendChannel = (typeof SEND_CHANNELS)[number];

/**
 * What the server pushes. `delivers: 'payload'` hands the subscriber the payload, unparsed (the renderer's bridge
 * modules parse it); `'nothing'` is a signal whose subscriber takes no argument.
 */
export const BRIDGE_EVENTS = {
  /** Batched transcript events (shared/ipc/aiChat.ts AiEventsPush). */
  onAiEvents: { channel: 'ai:events', delivers: 'payload' },
  /** An agent's availability changed (shared/ipc/aiChat.ts AiStatusPush). */
  onAiAgentStatus: { channel: 'ai:agentStatus', delivers: 'payload' },
  /** A guided setup step moved on (shared/ipc/aiChat.ts SetupState). */
  onAiSetup: { channel: 'ai:setupState', delivers: 'payload' },
  /** A server sign-in moved on (shared/properties/mcp.ts McpAuthPush). */
  onAiMcpAuth: { channel: 'ai:mcpAuthState', delivers: 'payload' },
  onAssetsChanged: { channel: 'assets:changed', delivers: 'nothing' },
  /** `.webstudio/apps/` changed: the folders whose files moved (shared/properties/appFolders.ts AppFoldersChange). */
  onAppFoldersChanged: { channel: 'apps:foldersChanged', delivers: 'payload' },
  onCssChanged: { channel: 'css:changed', delivers: 'nothing' },
  onCmsChanged: { channel: 'cms:changed', delivers: 'nothing' },
  onPageMaybeChanged: { channel: 'page:maybe-changed', delivers: 'payload' },
  onTerminalData: { channel: 'terminal:data', delivers: 'payload' },
  onTerminalExit: { channel: 'terminal:exit', delivers: 'payload' },
  onTerminalProcess: { channel: 'terminal:process', delivers: 'payload' },
  onTerminalTitle: { channel: 'terminal:title', delivers: 'payload' },
  onDevLog: { channel: 'dev:log', delivers: 'payload' },
  onPreviewFailed: { channel: 'dev:preview-failed', delivers: 'payload' },
  onDevExit: { channel: 'dev:exit', delivers: 'payload' },
  /** Main restarting the dev server on purpose (shared/ipc/devRestart.ts, parseDevRestartNotice). */
  onDevRestart: { channel: 'dev:restart', delivers: 'payload' },
  /** A project change a running dev server never loads, or a package install (shared/ipc/devServerControl.ts, parseDevProjectChange). */
  onDevProjectChange: { channel: 'dev:projectChange', delivers: 'payload' },
  /** The server asks the person something: a file or folder, a notice, a copy (shared/ipc/hostAsks.ts HostAsk). */
  onHostAsk: { channel: 'host:ask', delivers: 'payload' },
  /** Preferences another page of this server changed (shared/ipc/keptPreferences.ts). */
  onPreferencesChanged: { channel: 'preferences:changed', delivers: 'payload' },
  onProgress: { channel: 'progress', delivers: 'payload' },
  onStudioProgress: { channel: 'studio:progress', delivers: 'payload' },
  /** Bytes of the dictation model received so far (shared/properties/voice/dictationModel.ts, parseDownloadProgress). */
  onDictationProgress: { channel: 'dictation:progress', delivers: 'payload' },
  /** The update popup's state changed (shared/ipc/updateState.ts UpdateState). */
  onUpdateState: { channel: 'update:state', delivers: 'payload' },
  onAppShareProgress: { channel: 'apps:shareProgress', delivers: 'payload' },
  onAppStorageChanged: { channel: 'apps:storageChanged', delivers: 'payload' },
  onAppPersonChanged: { channel: 'apps:personChanged', delivers: 'nothing' },
  onAppAuthChanged: { channel: 'apps:authChanged', delivers: 'payload' },
  /** Live output from `npm create astro@latest`, shown in the new-project wizard. */
  onCreateLog: { channel: 'create:log', delivers: 'payload' },
  /** The dependency install on open moved on (shared/ipc/dependencyInstall.ts, parseDependencyStateNotice). */
  onDependencyState: { channel: 'deps:state', delivers: 'payload' },
  /** A folder the app's icon or a second launch handed over while the window listens (shared/ipc/folderOpen.ts FolderOpenChoice). */
  onFolderOpened: { channel: 'project:folderOpened', delivers: 'payload' },
  /** An offer or a notice about a `webstudio://` link, while the window listens (shared/ipc/deepLinkChannel.ts DeepLinkMessage). */
  onDeepLink: { channel: 'deepLink:message', delivers: 'payload' },
  /** Live output of the command that adds EmDash to the open project, shown in its dialog. */
  onEmDashInstallLog: { channel: 'emdash:installLog', delivers: 'payload' },
  onFsChanged: { channel: 'fs:changed', delivers: 'payload' },
  /** A Markdown file the Instructions panel lists changed outside the app, or the hidden paths did: `{ files }`, project-relative. */
  onInstructionsChanged: { channel: 'instructions:changed', delivers: 'payload' },
  /** Folders the Files panel follows changed on disk (shared/ipc/fileExplorer.ts parseFilesChanged). */
  onFilesChanged: { channel: 'files:changed', delivers: 'payload' },
  /** The window wants to close while the Files editor holds unsaved text: settle it, then answer `files:allowClose`. */
  onFilesCloseRequested: { channel: 'files:closeRequested', delivers: 'nothing' },
} as const satisfies Readonly<Record<string, EventRow>>;

interface ShapedRow<Channel extends string> {
  readonly channel: Channel;
  readonly payload: (...args: never[]) => unknown;
}

interface EventRow {
  readonly channel: Exclude<IpcEventChannel, `menu:${string}`>;
  readonly delivers: 'payload' | 'nothing';
}

// ---------------------------------------------------------------------------
// The bridge's types, derived from the rows
// ---------------------------------------------------------------------------

type InvokeSurface = {
  readonly [Method in keyof typeof BRIDGE_INVOKE]: (
    ...args: undefined extends IpcPayloads[(typeof BRIDGE_INVOKE)[Method]]
      ? [payload?: IpcPayloads[(typeof BRIDGE_INVOKE)[Method]]]
      : [payload: IpcPayloads[(typeof BRIDGE_INVOKE)[Method]]]
  ) => Promise<unknown>;
};

type ShapedInvokeSurface = {
  readonly [Method in keyof typeof BRIDGE_INVOKE_SHAPED]: (...args: Parameters<(typeof BRIDGE_INVOKE_SHAPED)[Method]['payload']>) => Promise<unknown>;
};

type SendSurface = {
  readonly [Method in keyof typeof BRIDGE_SEND]: (...args: Parameters<(typeof BRIDGE_SEND)[Method]['payload']>) => void;
};

type EventSurface = {
  readonly [Method in keyof typeof BRIDGE_EVENTS]: (typeof BRIDGE_EVENTS)[Method]['delivers'] extends 'nothing'
    ? (callback: () => void) => () => void
    : (callback: (data: unknown) => void) => () => void;
};

/** Every member of the bridge that is a row of this file. */
export type BridgeRows = InvokeSurface & ShapedInvokeSurface & SendSurface & EventSurface;

/** The members no row describes: each transport supplies its own. */
export interface BridgeExtras {
  /**
   * The operating system of the computer the project's files are on: the server's. Paths are compared and split
   * by it. Keyboard shortcuts follow the computer the person types on instead (src/lib/clientPlatform.ts).
   */
  readonly platform: NodeJS.Platform;
  /** The path of a file the person dropped, where the page can know one: Electron's own window only. */
  readonly getFilePath: (file: File) => string | undefined;
  /** A command of the application menu, by its name: `menu:<name>` (shared/ipc/ipcEvents.ts MENU_EVENT_NAMES). */
  readonly onMenu: (name: MenuEventName, callback: (data?: unknown) => void) => () => void;
}

// ---------------------------------------------------------------------------
// Building the bridge
// ---------------------------------------------------------------------------

/** How a bridge reaches the other side. Payloads and results are untyped here; each side parses what it receives. */
export interface BridgeTransport {
  readonly invoke: (channel: IpcChannel, payload: unknown) => Promise<unknown>;
  readonly send: (channel: SendChannel, payload: unknown) => void;
  /** Subscribes to a pushed channel; the answer unsubscribes. */
  readonly on: (channel: IpcEventChannel, listener: (payload: unknown) => void) => () => void;
}

/** `window.avb` over `transport`: one method per row, plus the members only the transport knows. */
export function buildBridge(transport: BridgeTransport, extras: Pick<BridgeExtras, 'platform' | 'getFilePath'>): BridgeRows & BridgeExtras {
  const rows: BridgeRows = {
    ...mapRows<typeof BRIDGE_INVOKE, InvokeSurface>(BRIDGE_INVOKE, (channel) => (payload?: unknown) => transport.invoke(channel, payload)),
    ...mapRows<typeof BRIDGE_INVOKE_SHAPED, ShapedInvokeSurface>(
      BRIDGE_INVOKE_SHAPED,
      (row) =>
        (...args: Parameters<typeof row.payload>) =>
          transport.invoke(row.channel, row.payload(...args)),
    ),
    ...mapRows<typeof BRIDGE_SEND, SendSurface>(
      BRIDGE_SEND,
      (row) =>
        (...args: never[]) =>
          transport.send(row.channel, shaped(args, row.payload)),
    ),
    ...mapRows<typeof BRIDGE_EVENTS, EventSurface>(
      BRIDGE_EVENTS,
      (row) => (callback: (data?: unknown) => void) => transport.on(row.channel, row.delivers === 'nothing' ? () => callback() : callback),
    ),
  };
  return {
    ...rows,
    platform: extras.platform,
    getFilePath: extras.getFilePath,
    onMenu: (name, callback) => transport.on(`menu:${name}`, callback),
  };
}

function shaped(args: never[], payload: (...args: never[]) => unknown): unknown {
  return payload(...args);
}

/**
 * `table` with each row replaced by what `make` builds from it, typed as the surface the caller declares. The
 * one assertion of this file: `Object.fromEntries` forgets which key holds which value, and every caller's `make`
 * builds the same function shape for every row, which the surface types above describe row by row.
 */
function mapRows<Table extends Readonly<Record<string, unknown>>, Surface>(table: Table, make: (row: Table[keyof Table]) => unknown): Surface {
  const entries = Object.entries(table).map(([method, row]) => [method, make(row as Table[keyof Table])] as const);
  return Object.fromEntries(entries) as Surface;
}
