# What a browser's tab gets of the desktop app

Written by `node scripts/reports/browserParity.mts` from `shared/ipc/browserParity.ts`; edit the table, not this file.

Every method of the bridge and every command of the menu is listed. A tab gets each one from the server, or from the page
itself. A **browser suite** is a file of `test/electron/http/` that was seen to make the call in a real browser; "—" means
no browser suite makes it (the server's registration of its channel is checked by the parity suite).

## Only a native window can do this

| What | Why a browser cannot | What the tab shows instead |
| --- | --- | --- |
| Zoom and developer tools from the menu | A page is given no way to set the browser’s zoom or to open its tools. | The menu rows stay and name the browser’s own key. |
| Closing, minimising and zooming the window from the menu | A page cannot close or resize a window the person opened. | The menu rows stay and name the browser’s key, where it has one. |
| Hiding the application, the Services menu, bringing all windows forward (macOS) | These belong to an installed application; a tab is not one. | The menu rows stay and say the system does this itself. |
| The path of a dropped file or folder | A browser gives a page a dropped file’s bytes and name, never where it lies. | The bytes are sent to the server. A dropped project folder is looked for on disk and opened where it lies, or copied, which the page says. |
| Being the target of `webstudio://` links and of “Open with” in the file manager | The system hands these to an installed program, not to a tab. | The installed launcher passes them to the running server, which shows them in the open tab. |
| Holding the window open with a question of the app’s own | A browser shows only its own “Leave site?” question, with its own words. | The browser’s question, while the Files editor holds unsaved text. |

## What a call needs of the computer

| Need | What it is | With the desktop shell | In a browser’s tab |
| --- | --- | --- | --- |
| picker | a file or folder picker | `dialogs.showOpenDialog` → `ShellBridge.pickFolder` / `pickFiles` | the page draws its own folder browser (`host:ask`) |
| fileManager | showing a file in the file manager | `shell.showItemInFolder` → `ShellBridge.showInFileManager` | the server opens the file manager of the computer it runs on (electron/host/node/systemOpener.ts) |
| trash | the bin | `shell.trashItem` | the same: the server moves the file to the bin itself |
| openExternal | opening a web page | `shell.openExternal` → `ShellBridge.openExternal` | a link the person presses opens in a new tab; one a job raises opens in the computer’s browser |
| clipboard | the clipboard | `clipboard.writeText` → `ShellBridge.writeClipboardText` | the page that asked writes it (`host:ask`), and says so where the browser refuses |
| notice | a notice that waits for an answer | `dialogs.showMessageBox` | the page draws the notice (`host:ask`) |
| window | the app’s window | `remote.run` → `ShellBridge.window` | quit and open-in-browser run; the window itself is the browser’s |
| headlessBrowser | a browser engine off screen | `capture.photographPage` / `measurePage` / `shrinkImage` | the same: the server drives a Chromium found on the computer, and says so where there is none |
| microphone | the system’s microphone permission | `microphone()` of the platform | the browser asks for the microphone itself |
| updates | the app’s updater | `updates` of the platform | the same popup, fed by the server |
| pageEdit | undo, redo, copy and paste on the focused field | the page answers itself | the page runs the browser’s own editing command (src/ipc/transport/nativeEdits.ts) |
| pagePicture | a picture of the page | the page answers itself | the page draws itself (src/ipc/transport/pageCaptures.ts) |

## Menu commands

| Command | In a tab | Needs | Browser suite |
| --- | --- | --- | --- |
| settings | runs | — | — |
| openProject | runs | — | browserParity |
| closeProject | runs | — | — |
| undo | runs | — | browserEditor |
| redo | runs | — | browserEditor |
| cut | runs | pageEdit | — |
| copy | runs | pageEdit | — |
| paste | runs | pageEdit | — |
| selectAll | runs | pageEdit | — |
| copySelection | runs | clipboard | browserParity |
| insert | runs | — | — |
| restartPreview | runs | — | — |
| refreshSite | runs | — | — |
| hardRefreshSite | runs | — | — |
| reloadWebstudio | runs | — | — |
| toggleDevTools | the browser does it (F12) | — | — |
| resetZoom | the browser does it (Ctrl+0) | — | — |
| zoomIn | the browser does it (Ctrl++) | — | — |
| zoomOut | the browser does it (Ctrl+-) | — | — |
| toggleFullScreen | runs | window | — |
| checkForUpdates | runs | updates | — |
| about | runs | — | — |
| quit | runs | window | — |
| close | the browser does it (Ctrl+W) | window | — |
| minimize | the browser does it | window | — |
| zoomWindow | the browser does it | window | — |
| services | the system does it | — | — |
| hide | the system does it | — | — |
| hideOthers | the system does it | — | — |
| showAll | the system does it | — | — |
| bringAllToFront | the system does it | — | — |

## Bridge methods

506 methods: 495 from the server, 11 answered by the page; 121 seen in a browser suite.

| Method | Channel | A tab gets it from | Needs | Browser suite |
| --- | --- | --- | --- | --- |
| platform | — | server | — | — |
| getFilePath | — | page | — | — |
| onMenu | — | page | — | — |
| createDefaultsCanvas | project:createDefaultsCanvas | server | — | — |
| removeDefaultsCanvas | project:removeDefaultsCanvas | server | — | — |
| listInstructions | instructions:list | server | — | browserApps |
| readInstruction | instructions:read | server | — | — |
| writeInstruction | instructions:write | server | — | — |
| createInstruction | instructions:create | server | — | — |
| createInstructionFolder | instructions:createFolder | server | — | — |
| revealInstruction | instructions:reveal | server | fileManager | — |
| listAgents | agents:list | server | — | browserAway |
| saveAgent | agents:save | server | — | — |
| deleteAgent | agents:delete | server | trash | — |
| projectMetadata | project:metadata | server | — | browserApps |
| writeProjectMetadata | project:writeMetadata | server | — | — |
| pickProjectFolder | project:pickFolder | server | picker | — |
| rolesIdentity | roles:identity | server | — | browserApps |
| githubSearchUsers | github:searchUsers | server | — | — |
| studioStatus | studio:status | server | — | — |
| installStudio | studio:install | server | picker | — |
| setStudioAuth | studio:setAuth | server | — | — |
| upgradeStudio | studio:upgrade | server | — | — |
| studioUpgradeCheck | studio:upgradeCheck | server | — | — |
| restoreStudio | studio:restore | server | — | — |
| createAstroProject | project:createAstro | server | — | — |
| parentDialog | project:parentDialog | server | picker | — |
| openSiteDialog | project:openSiteDialog | server | picker | browserParity |
| checkAstroCopy | project:checkAstroCopy | server | — | — |
| createAstroCopy | project:createAstroCopy | server | — | — |
| inspectFolder | project:inspectFolder | server | — | browserParity |
| takeOpenedFolders | project:takeOpenedFolders | server | — | browserApps |
| takeDeepLinks | deepLink:take | server | — | browserApps |
| answerDeepLink | deepLink:answer | server | — | — |
| projectOpenLink | deepLink:projectLink | server | — | — |
| designSession | design:session | server | — | browserApps |
| createStarter | project:createStarter | server | — | — |
| scanProject | project:scan | server | — | browserApps |
| listProjectClasses | project:classes | server | — | browserApps |
| watchProject | watch:start | server | — | browserApps |
| listAssets | assets:list | server | — | browserApps |
| pickUploadAssets | assets:pickUpload | server | picker | — |
| uploadAssets | assets:upload | server | — | browserParity |
| importPastedImages | assets:importPasted | server | — | — |
| moveAsset | assets:move | server | — | — |
| convertAsset | assets:convert | server | trash | — |
| renameAsset | assets:rename | server | — | — |
| deleteAsset | assets:delete | server | trash | — |
| mkdirAssets | assets:mkdir | server | — | — |
| readAssetText | assets:readText | server | — | — |
| writeAssetText | assets:writeText | server | — | — |
| readSymbolSource | src:readSymbol | server | — | — |
| resolveSourcePath | src:resolvePath | server | — | browserApps |
| assetDimensions | assets:dimensions | server | — | — |
| readSourceText | src:readText | server | — | browserApps |
| writeSourceText | src:writeText | server | — | — |
| copySelection | selection:copy | server | clipboard | browserParity |
| listCms | cms:list | server | — | browserApps |
| readCms | cms:read | server | — | — |
| writeCms | cms:write | server | — | — |
| createCms | cms:create | server | — | — |
| deleteCms | cms:delete | server | trash | — |
| cmsUsage | cms:usage | server | — | — |
| cmsAssetRef | cms:assetRef | server | — | — |
| cmsConstants | cms:constants | server | — | — |
| editCmsConstants | cms:editConstants | server | — | — |
| resolveImport | project:resolveImport | server | — | — |
| cmsMeta | cms:meta | server | — | — |
| contentConfig | content:config | server | — | — |
| cssVariables | css:variables | server | — | browserApps |
| setCssVariable | css:setVariable | server | — | — |
| moveCssVariables | css:moveVariables | server | — | — |
| addCssVariables | css:addVariables | server | — | — |
| renameCssVariables | css:renameVariables | server | — | — |
| scanBreakpointSync | breakpointSync:scan | server | — | — |
| scanBreakpointUsage | breakpointSync:usage | server | — | — |
| applyBreakpointSync | breakpointSync:apply | server | — | — |
| restoreBreakpointSync | breakpointSync:restore | server | — | — |
| setCssSectionTitle | css:setSectionTitle | server | — | — |
| removeCssSection | css:removeSection | server | — | — |
| addCssSection | css:addSection | server | — | — |
| moveCssHeading | css:moveHeading | server | — | — |
| contentCollections | content:collections | server | — | browserApps |
| contentEntries | content:entries | server | — | — |
| writeContentEntry | content:writeEntry | server | — | — |
| validateContentEntry | content:validate | server | — | — |
| contentTargets | content:targets | server | — | — |
| contentRenamePlan | content:renamePlan | server | — | — |
| renameContentEntry | content:rename | server | — | — |
| contentRemoteRead | content:remoteRead | server | — | — |
| contentRemoteEdit | content:remoteEdit | server | — | — |
| restSourceRequest | cmsRest:request | server | — | — |
| setCmsMeta | cms:setMeta | server | — | — |
| listRecents | recents:list | server | — | browserParity |
| addRecent | recents:add | server | — | browserApps |
| removeRecent | recents:remove | server | — | — |
| refreshThumb | recents:refreshThumb | server | headlessBrowser | — |
| readPage | page:read | server | — | browserApps |
| parsePageSource | page:parse | server | — | — |
| editPage | page:edit | server | — | browserApps |
| editPageBatch | page:editBatch | server | — | — |
| previewPageEdit | page:previewEdit | server | — | — |
| createPage | page:create | server | — | — |
| createPageTemplate | pageTemplate:create | server | — | — |
| planPageTemplate | pageTemplate:plan | server | — | — |
| sampleDataSource | pageTemplate:sample | server | — | — |
| setProjectEnv | project:setEnv | server | — | — |
| listSecrets | secrets:list | server | — | browserApps |
| readSecret | secrets:read | server | — | — |
| applySecretsChange | secrets:apply | server | — | — |
| ignoreSecretsFile | secrets:ignore | server | — | — |
| readMcp | mcp:read | server | — | — |
| readMcpText | mcp:readText | server | — | — |
| revealMcpServer | mcp:reveal | server | — | — |
| applyMcpChange | mcp:apply | server | — | — |
| saveMcpText | mcp:saveText | server | — | — |
| readMcpCodex | mcp:readCodex | server | — | — |
| revealMcpCodexServer | mcp:revealCodex | server | — | — |
| applyMcpCodexChange | mcp:applyCodex | server | — | — |
| deletePage | page:delete | server | — | — |
| movePage | page:move | server | — | — |
| planPageSettings | page:planSettings | server | — | — |
| applyPageSettings | page:applySettings | server | — | — |
| revertPageSettings | page:revertSettings | server | — | — |
| planRemovePages | page:planRemoveMany | server | — | — |
| removePages | page:removeMany | server | — | — |
| readPageTemplate | page:readTemplate | server | — | — |
| retargetPageTemplate | page:retargetTemplate | server | — | — |
| setPageRendering | page:setRendering | server | — | — |
| planRenderingAdapter | page:planAdapter | server | — | — |
| addRenderingAdapter | page:addAdapter | server | — | — |
| readSiteHosting | site:readHosting | server | — | — |
| planSiteHosting | site:planHosting | server | — | — |
| applySiteHosting | site:applyHosting | server | — | — |
| readSiteIntegrations | site:readIntegrations | server | — | — |
| planSiteIntegration | site:planIntegration | server | — | — |
| applySiteIntegration | site:applyIntegration | server | — | — |
| createPageFolder | pagefolder:create | server | — | — |
| renamePageFolder | pagefolder:rename | server | — | — |
| deletePageFolder | pagefolder:delete | server | — | — |
| importPathFor | page:importPathFor | server | — | — |
| rebaseImport | page:rebaseImport | server | — | — |
| createComponent | component:create | server | — | — |
| discardComponent | component:discard | server | — | — |
| duplicateComponent | component:duplicate | server | — | — |
| planComponentRename | component:planRename | server | — | — |
| renameComponent | component:rename | server | — | — |
| revertComponentRename | component:revertRename | server | — | — |
| planComponentRemoval | component:planRemove | server | — | — |
| removeComponent | component:remove | server | trash | — |
| restoreRemovedComponent | component:restoreRemoved | server | — | — |
| componentProperties | component:properties | server | — | — |
| editComponentProperties | component:editProperties | server | — | — |
| revertComponentProperties | component:revertProperties | server | — | — |
| previewPropertyRemoval | component:previewPropertyRemoval | server | — | — |
| componentUsage | component:usage | server | — | — |
| componentClassUsage | component:classUsage | server | — | — |
| recordStyleMove | styleMove:record | server | — | — |
| clearStyleMove | styleMove:clear | server | — | — |
| pendingStyleMove | styleMove:pending | server | — | browserApps |
| resolveStyleMove | styleMove:resolve | server | — | — |
| dynamicPaths | page:dynamicPaths | server | — | — |
| dynamicComponents | page:dynamicComponents | server | — | browserApps |
| emDashProject | emdash:project | server | — | browserWake |
| readSeo | seo:read | server | — | — |
| changeSeo | seo:change | server | — | — |
| setUpSeo | seo:setUp | server | — | — |
| revertSeo | seo:revert | server | — | — |
| readSeoSource | seo:readSource | server | — | — |
| saveSeoSource | seo:saveSource | server | — | — |
| readFonts | fonts:read | server | — | browserApps |
| inspectFonts | fonts:inspect | server | — | — |
| chooseFonts | fonts:choose | server | picker | — |
| previewFontSetup | fonts:preview | server | — | — |
| setUpFont | fonts:setUp | server | — | — |
| revertFonts | fonts:revert | server | — | — |
| previewFontChange | fonts:previewChange | server | — | — |
| changeFont | fonts:change | server | — | — |
| recoverFonts | fonts:recover | server | — | — |
| fontCatalog | fonts:catalog | server | — | — |
| fontPackages | fonts:packageFonts | server | — | — |
| previewOnlineFont | fonts:onlinePreview | server | — | — |
| fontSample | fonts:sample | server | — | — |
| fontCapabilities | fonts:capabilities | server | — | — |
| fontFileSample | fonts:fileSample | server | — | — |
| readRedirects | redirects:read | server | — | — |
| previewRedirects | redirects:preview | server | — | — |
| changeRedirects | redirects:change | server | — | — |
| revertRedirects | redirects:revert | server | — | — |
| readRedirectsSource | redirects:readSource | server | — | — |
| saveRedirectsSource | redirects:saveSource | server | — | — |
| traceSetting | trace:read | server | — | — |
| previewTracedLiteral | trace:preview | server | — | — |
| changeTracedLiteral | trace:change | server | — | — |
| revertTracedLiteral | trace:revert | server | — | — |
| readConfigOptions | config:read | server | — | — |
| previewConfigOptions | config:preview | server | — | — |
| changeConfigOptions | config:change | server | — | — |
| revertConfigOptions | config:revert | server | — | — |
| readConfigSource | config:readSource | server | — | — |
| saveConfigSource | config:saveSource | server | — | — |
| readPackages | packages:read | server | — | — |
| consentPackages | packages:consent | server | — | — |
| checkPackages | packages:check | server | — | — |
| searchPackages | packages:search | server | — | — |
| packageDetails | packages:details | server | — | — |
| packageFlags | packages:flags | server | — | — |
| planPackageChange | packages:plan | server | — | — |
| startPackageChange | packages:start | server | — | — |
| packageJob | packages:job | server | — | — |
| cancelPackageChange | packages:cancel | server | — | — |
| readSeoGenerated | seo:generated | server | — | — |
| buildSeo | seo:build | server | — | — |
| cancelSeoBuild | seo:cancelBuild | server | — | — |
| emDashInstallPlan | emdash:installPlan | server | — | — |
| emDashInstall | emdash:install | server | — | — |
| emDashInstallCancel | emdash:installCancel | server | — | — |
| emDashAdminUrl | emdash:adminUrl | server | — | — |
| injectedRoutes | project:injectedRoutes | server | — | browserApps |
| sampleEntry | content:sampleEntry | server | — | — |
| sampleValue | content:sampleValue | server | — | browserApps |
| renderAuditPage | audit:render | server | — | browserApps |
| measureAuditPage | audit:measure | server | headlessBrowser | — |
| startDevServer | dev:start | server | — | browserApps |
| stopDevServer | dev:stop | server | — | — |
| diagnoseDev | dev:diagnose | server | — | — |
| inspectDevPage | dev:inspect | server | — | browserApps |
| probeDevPage | dev:probe | server | — | browserApps |
| devNetwork | dev:network | server | — | browserApps |
| setDevNetwork | dev:setNetwork | server | — | — |
| restartDevServer | dev:restartServer | server | — | — |
| listStyleFiles | style:listFiles | server | — | browserApps |
| listAstroStyleFiles | style:listAstroStyles | server | — | browserApps |
| readStyleFile | style:readFile | server | — | browserCaptures |
| writeStyleFile | style:writeFile | server | — | — |
| selectorUsage | style:selectorUsage | server | — | browserApps |
| removeSelectors | style:removeSelectors | server | — | — |
| restoreSelectors | style:restoreSelectors | server | — | — |
| gitInfo | git:info | server | — | browserApps |
| ghStatus | git:ghStatus | server | — | — |
| gitInit | git:init | server | — | — |
| gitCheckout | git:checkout | server | — | — |
| previewAtCommit | preview:atCommit | server | — | — |
| previewStop | preview:stop | server | — | — |
| checkPreview | preview:check | server | — | browserCaptures |
| gitLog | git:log | server | — | — |
| gitCommitDiff | git:commitDiff | server | — | — |
| gitAvatars | git:avatars | server | — | — |
| gitAllFiles | git:allFiles | server | — | — |
| gitStatus | git:status | server | — | — |
| gitWorktrees | git:worktrees | server | — | — |
| gitPark | git:park | server | — | — |
| gitUnpark | git:unpark | server | — | — |
| gitMerge | git:merge | server | — | — |
| gitResolveMerge | git:resolveMerge | server | — | — |
| gitDeleteBranch | git:deleteBranch | server | — | — |
| gitCommit | git:commit | server | — | — |
| gitRestoreFile | git:restoreFile | server | — | — |
| gitRestoreProject | git:restoreProject | server | — | — |
| gitPush | git:push | server | — | — |
| gitPull | git:pull | server | — | — |
| gitIncoming | git:incoming | server | — | — |
| gitRepositories | git:repositories | server | — | — |
| gitClone | git:clone | server | picker | — |
| gitConnect | git:connect | server | — | — |
| githubStartStatus | github:startStatus | server | — | — |
| githubStartRepositories | github:startRepositories | server | — | — |
| githubStartInspect | github:startInspect | server | — | — |
| githubStartCreate | github:startCreate | server | — | — |
| ensureDependencies | deps:ensure | server | — | browserApps |
| retryDependencies | deps:retry | server | — | — |
| dependencyOutput | deps:output | server | — | — |
| publishStart | publish:start | server | — | — |
| publishState | publish:state | server | — | browserApps |
| publishStop | publish:stop | server | — | — |
| publishBackground | publish:background | server | — | browserApps |
| publishDismiss | publish:dismiss | server | — | — |
| publishAvailability | publish:availability | server | — | browserApps |
| publishedSiteURL | publish:siteURL | server | — | — |
| publishingRepositories | publish:repository | server | — | — |
| discoverPublishing | publish:discover | server | — | browserApps |
| publishingAccount | publish:account | server | — | — |
| setUpPublishWorker | publish:workerSetup | server | — | — |
| createNetlifySite | publish:netlifySite | server | — | — |
| publishingCustomHost | publish:custom | server | — | — |
| cmsConnections | cmsConnections:list | server | — | browserApps |
| saveCmsConnection | cmsConnections:save | server | — | — |
| removeCmsConnection | cmsConnections:remove | server | — | — |
| checkCmsConnection | cmsConnections:check | server | — | — |
| sanityLogin | cmsConnections:sanityLogin | server | — | — |
| sanitySite | cmsConnections:sanitySite | server | — | browserApps |
| remoteCollections | cmsRemote:collections | server | — | — |
| remoteDocuments | cmsRemote:documents | server | — | — |
| remoteDocument | cmsRemote:document | server | — | — |
| remoteTemplate | cmsRemote:template | server | — | — |
| writeRemoteDocument | cmsRemote:write | server | — | — |
| remoteReferenceOptions | cmsRemote:references | server | — | — |
| actOnRemoteDocument | cmsRemote:act | server | — | — |
| remoteHistory | cmsRemote:history | server | — | — |
| restoreRemoteRevision | cmsRemote:restore | server | — | — |
| uploadRemoteAsset | cmsRemote:upload | server | picker | — |
| linkPreview | cmsRemote:linkPreview | server | — | — |
| createRemoteDocument | cmsRemote:create | server | — | — |
| deleteRemoteDocuments | cmsRemote:delete | server | — | — |
| moveRemoteDocument | cmsRemote:move | server | — | — |
| listApps | apps:list | server | — | browserApps |
| pickAppFile | apps:pickFile | server | picker | — |
| stageGitHubApp | apps:stageGitHub | server | — | — |
| appRepositories | apps:githubRepositories | server | — | — |
| appReleases | apps:githubReleases | server | — | — |
| commitApp | apps:commit | server | — | — |
| discardApp | apps:discard | server | — | — |
| uninstallApp | apps:uninstall | server | — | — |
| checkAppUpdates | apps:checkUpdates | server | — | browserApps |
| applyAppUpdate | apps:applyUpdate | server | — | — |
| appFolders | apps:folders | server | — | browserApps |
| revealAppFolder | apps:revealFolder | server | fileManager | — |
| appMarketplace | apps:marketplace | server | — | browserApps |
| installMarketplaceApp | apps:installMarketplace | server | — | — |
| setAppAutoUpdate | apps:setAutoUpdate | server | — | — |
| appRepositoryVisibility | apps:repositoryVisibility | server | — | — |
| scanAppSecrets | apps:scanSecrets | server | — | — |
| appRepositoryStatus | apps:repositoryStatus | server | — | — |
| makeAppRepositoryPublic | apps:makePublic | server | — | — |
| addAppLicense | apps:addLicense | server | — | — |
| shareApp | apps:share | server | — | — |
| switchAppSource | apps:switchSource | server | — | — |
| checkMarketplaceApp | apps:checkMarketplace | server | — | — |
| submitMarketplaceApp | apps:submitMarketplace | server | — | — |
| readAppSettings | apps:readSettings | server | — | browserApps |
| writeAppSettings | apps:writeSettings | server | — | — |
| appFileStamps | apps:fileStamps | server | — | — |
| appStorageGet | apps:storageGet | server | — | browserApps |
| appStorageSet | apps:storageSet | server | — | browserApps |
| appStorageKeys | apps:storageKeys | server | — | browserApps |
| watchAppStorage | apps:storageWatch | server | — | browserApps |
| appPerson | apps:person | server | — | browserApps |
| appPeople | apps:people | server | — | browserApps |
| appHostVersion | apps:hostVersion | server | — | browserApps |
| appCanvasSnapshot | apps:canvasSnapshot | page | pagePicture | browserCaptures |
| appFiles | apps:files | server | — | browserApps |
| connectAppAuth | apps:authConnect | server | openExternal | — |
| appAuthStatus | apps:authStatus | server | — | browserApps |
| appAuthToken | apps:authToken | server | — | — |
| disconnectAppAuth | apps:authDisconnect | server | — | — |
| appNetFetch | apps:netFetch | server | — | browserApps |
| appNetStream | apps:netStream | server | — | browserApps |
| mediaConnections | mediaHosting:connections | server | — | browserParity |
| saveMediaConnection | mediaHosting:save | server | — | — |
| removeMediaConnection | mediaHosting:remove | server | — | — |
| discoverMediaAccounts | mediaHosting:discover | server | — | — |
| connectMediaAccount | mediaHosting:connectAccount | server | — | — |
| listHostedMedia | mediaHosting:list | server | — | — |
| startVideoUpload | mediaHosting:videoUpload | server | — | — |
| pickUploadHostedMedia | mediaHosting:pickUpload | server | picker | — |
| uploadHostedMedia | mediaHosting:upload | server | — | — |
| createHostedFolder | mediaHosting:createFolder | server | — | — |
| renameHostedMedia | mediaHosting:rename | server | — | — |
| deleteHostedMedia | mediaHosting:delete | server | — | — |
| reorderHostedMedia | mediaHosting:reorder | server | — | — |
| replaceHostedMedia | mediaHosting:replace | server | picker | — |
| replaceAsset | assets:replace | server | picker | — |
| gitPublish | git:publish | server | — | — |
| openExternal | shell:openExternal | page | openExternal | — |
| pendingProject | project:pending | server | — | browserApps |
| closeProject | project:close | server | — | browserWake |
| aiAgents | ai:agents | server | — | browserAway |
| aiInstallAgent | ai:installAgent | server | openExternal | — |
| aiTrust | ai:trust | server | — | — |
| aiPrewarm | ai:prewarm | server | — | — |
| aiChats | ai:chats | server | — | browserAway |
| aiChatCreate | ai:chatCreate | server | — | browserAway |
| aiChatUpdate | ai:chatUpdate | server | — | — |
| aiChatDelete | ai:chatDelete | server | — | — |
| aiChatRead | ai:chatRead | server | — | — |
| aiChatImage | ai:chatImage | server | headlessBrowser | — |
| aiPrompt | ai:prompt | server | — | — |
| aiSteer | ai:steer | server | — | — |
| aiCompact | ai:compact | server | — | — |
| aiPinsRead | ai:pinsRead | server | — | browserApps |
| aiPinsWrite | ai:pinsWrite | server | — | — |
| aiAutoCompactGet | ai:autoCompactGet | server | — | browserAway |
| aiAutoCompactSet | ai:autoCompactSet | server | — | — |
| aiChatFork | ai:chatFork | server | — | — |
| aiExternalSessions | ai:externalSessions | server | — | — |
| aiChatImport | ai:chatImport | server | — | — |
| aiChatMove | ai:chatMove | server | — | — |
| aiSections | ai:sections | server | — | — |
| aiDiff | ai:diff | server | — | — |
| aiMentions | ai:mentions | server | — | browserAway |
| aiScreenshot | ai:screenshot | page | pagePicture | browserCaptures |
| aiRecord | ai:record | page | pagePicture | browserCaptures |
| aiCancel | ai:cancel | server | — | — |
| aiElicitation | ai:elicitation | server | — | — |
| aiChatCatchUp | ai:chatCatchUp | server | — | browserAway |
| aiPermission | ai:permission | server | — | — |
| aiSetOption | ai:setOption | server | — | — |
| aiRemember | ai:remember | server | — | — |
| aiReview | ai:review | server | — | — |
| aiSetup | ai:setup | server | openExternal | browserAway |
| aiMcpAuth | ai:mcpAuth | server | openExternal | — |
| aiBilling | ai:billing | server | — | browserAway |
| answerHostAsk | host:answer | server | — | browserParity |
| runHostCommand | host:command | server | window | — |
| copyOnHost | host:copy | server | clipboard | — |
| listFolder | folders:list | server | — | browserAway |
| folderPlaces | folders:places | server | — | browserParity |
| createFolder | folders:create | server | — | — |
| findDroppedFolder | folders:find | server | — | browserParity |
| keepUploadedFolder | folders:keep | server | — | — |
| projectFileOf | folders:projectFile | server | — | — |
| releaseUploads | folders:release | server | — | browserParity |
| keepPreferences | preferences:keep | server | — | browserApps |
| keepRestRecord | rest:keep | server | — | browserRest |
| takeRestRecord | rest:take | server | — | browserRest |
| startTerminal | terminal:start | server | — | browserParity |
| resizeTerminal | terminal:resize | server | — | — |
| closeTerminal | terminal:close | server | — | — |
| holdTerminal | terminal:hold | server | — | browserTerminalSleep |
| keepTerminal | terminal:keep | server | — | browserTerminalSleep |
| showTerminal | terminal:show | server | — | browserTerminalSleep |
| readTerminal | terminal:read | server | — | browserTerminalSleep |
| terminalState | terminal:state | server | — | browserTerminalSleep |
| settings | settings:get | server | — | browserApps |
| setPreference | settings:set | server | notice | — |
| setLocale | locale:set | server | — | browserApps |
| readUpdateState | update:read | server | updates | browserApps |
| actOnUpdate | update:act | server | updates | — |
| dictationStatus | dictation:status | server | — | browserAway |
| dictationDownload | dictation:download | server | — | — |
| dictationCancel | dictation:cancel | server | — | — |
| dictationRemove | dictation:remove | server | — | — |
| dictationReveal | dictation:reveal | server | fileManager | — |
| microphoneOpenSettings | microphone:openSettings | server | microphone | — |
| microphoneRequest | microphone:request | server | microphone | — |
| microphoneStatus | microphone:status | server | microphone | — |
| nativeCopy | native:copy | page | pageEdit | — |
| nativePaste | native:paste | page | pageEdit | — |
| nativeUndo | native:undo | page | pageEdit | — |
| nativeRedo | native:redo | page | pageEdit | — |
| codeIntel | codeIntel:request | server | — | — |
| codeFormat | code:format | server | — | — |
| listFiles | files:list | server | — | browserApps |
| readFile | files:read | server | — | browserParity |
| writeFile | files:write | server | — | — |
| createFileEntry | files:create | server | — | — |
| renameFileEntry | files:rename | server | — | — |
| transferFileEntries | files:transfer | server | — | — |
| trashFileEntries | files:trash | server | trash | — |
| importFileEntries | files:import | server | — | browserParity |
| revealFileEntry | files:reveal | server | fileManager | — |
| findFiles | files:find | server | — | — |
| watchFiles | files:watch | server | — | browserApps |
| fileGitStatus | files:gitStatus | server | — | browserApps |
| fileCommittedText | files:committedText | server | — | browserParity |
| guardFilesClose | files:guardClose | server | — | browserParity |
| allowFilesClose | files:allowClose | server | — | — |
| formatInfo | format:info | server | — | — |
| addAstroSupport | format:addAstroSupport | server | — | — |
| lintAuditsStatus | lintAudits:status | server | — | browserApps |
| runLintAudits | lintAudits:run | server | — | — |
| cancelLintAudits | lintAudits:cancel | server | — | — |
| planLintAudits | lintAudits:plan | server | — | — |
| applyLintAudits | lintAudits:apply | server | — | — |
| revertLintAudits | lintAudits:revert | server | — | — |
| terminalClipboardImage | terminal:clipboardImage | server | — | — |
| terminalInput | terminal:input | server | — | browserParity |
| terminalAck | terminal:ack | server | — | browserParity |
| aiAck | ai:ack | server | — | — |
| onAiEvents | ai:events | server | — | — |
| onAiAgentStatus | ai:agentStatus | server | — | — |
| onAiSetup | ai:setupState | server | — | — |
| onAiMcpAuth | ai:mcpAuthState | server | — | — |
| onAssetsChanged | assets:changed | server | — | browserParity |
| onAppFoldersChanged | apps:foldersChanged | server | — | — |
| onCssChanged | css:changed | server | — | browserApps |
| onCmsChanged | cms:changed | server | — | — |
| onPageMaybeChanged | page:maybe-changed | server | — | browserApps |
| onTerminalData | terminal:data | server | — | browserParity |
| onTerminalExit | terminal:exit | server | — | — |
| onTerminalProcess | terminal:process | server | — | browserParity |
| onTerminalTitle | terminal:title | server | — | — |
| onDevLog | dev:log | server | — | browserApps |
| onPreviewFailed | dev:preview-failed | server | — | browserParity |
| onDevExit | dev:exit | server | — | — |
| onDevRestart | dev:restart | server | — | — |
| onDevProjectChange | dev:projectChange | server | — | — |
| onHostAsk | host:ask | server | — | — |
| onPreferencesChanged | preferences:changed | server | — | browserApps |
| onProgress | progress | server | — | — |
| onStudioProgress | studio:progress | server | — | — |
| onDictationProgress | dictation:progress | server | — | — |
| onUpdateState | update:state | server | — | — |
| onAppShareProgress | apps:shareProgress | server | — | — |
| onAppStorageChanged | apps:storageChanged | server | — | browserApps |
| onAppPersonChanged | apps:personChanged | server | — | — |
| onAppAuthChanged | apps:authChanged | server | — | — |
| onCreateLog | create:log | server | — | — |
| onDependencyState | deps:state | server | — | — |
| onFolderOpened | project:folderOpened | server | — | browserWake |
| onDeepLink | deepLink:message | server | — | — |
| onEmDashInstallLog | emdash:installLog | server | — | — |
| onFsChanged | fs:changed | server | — | browserApps |
| onInstructionsChanged | instructions:changed | server | — | browserParity |
| onFilesChanged | files:changed | server | — | browserApps |
| onFilesCloseRequested | files:closeRequested | page | — | — |

## Webstudio apps

The suites run the shell’s page in the same headless Chromium as the tab, with no window behind it. The Apps API
steps of `browserApps` were also run once in the real shell (`node scripts/reports/shellApps.mts`, the packaged app
in WebKitGTK 2.52 on Linux, 2026-12-25): every method passed. The other suites named below, sign-in among them,
were not run in the system webview.

| What | Proof |
| --- | --- |
| Install from a zip file (bridge only: no control of the interface calls it) | `browserAppsLifecycle`, tab and shell |
| Update by installing a newer version over it | `browserAppsLifecycle`, tab and shell |
| Remove, with the values the app stored for this person | `browserAppsLifecycle`, tab and shell |
| Install and update from GitHub and the marketplace | below the browser only: `appService.test.ts`, `appMarketplace.test.ts` |
| The install review, with the hosts the app asks to reach | none: drawn only after a GitHub or marketplace download |
| Docked panel, extra frames, overlays, canvas calls, screenshots | `browserApps`, tab and shell |
| The app’s own storage | `browserApps` and `browserAppsLifecycle`, tab and shell |
| Command-line apps (`--permission`) | `cliApps.test.ts`, `cliAppsInstall.test.ts`, `cliAppModule.test.ts`; no window involved |
| Apps installed in the Electron app | they live in the project (`.webstudio/apps`), and per-person values in the same data folder (`hostPaths.test.ts`) |

### The Apps API

82 methods, each called by a running app in a tab and in the shell’s page (`browserApps`); 0 are reached only in part.
Sign-in, `net.fetch`, the insert drag and overrides are made to the end against stand-ins on this computer
(`browserAppsServices`). In the shell the sign-in is followed up to the address handed to the system’s browser.

| Method | Tab | Shell | Reached in part |
| --- | --- | --- | --- |
| app.info | works | works | — |
| role.get | works | works | — |
| role.can | works | works | — |
| settings.get | works | works | — |
| events.subscribe | works | works | — |
| events.unsubscribe | works | works | — |
| canvas.getViewport | works | works | — |
| canvas.setDevice | works | works | — |
| canvas.setWidth | works | works | — |
| canvas.scrollTo | works | works | — |
| canvas.snapshot | works | works | — |
| canvas.capture | works | works | — |
| canvas.startInsertDrag | works | works | — |
| canvas.insertDrag | works | works | — |
| canvas.highlight | works | works | — |
| canvas.setOutlineMode | works | works | — |
| panels.open | works | works | — |
| panels.close | works | works | — |
| panels.openRight | works | works | — |
| panels.get | works | works | — |
| selection.get | works | works | — |
| selection.set | works | works | — |
| page.get | works | works | — |
| page.open | works | works | — |
| component.open | works | works | — |
| page.list | works | works | — |
| page.getTree | works | works | — |
| page.findByAttribute | works | works | — |
| node.get | works | works | — |
| node.measure | works | works | — |
| node.key | works | works | — |
| node.find | works | works | — |
| node.setAttribute | works | works | — |
| node.removeAttribute | works | works | — |
| node.addClass | works | works | — |
| node.removeClass | works | works | — |
| node.setStyle | works | works | — |
| node.insert | works | works | — |
| node.remove | works | works | — |
| node.duplicate | works | works | — |
| history.undo | works | works | — |
| history.redo | works | works | — |
| history.begin | works | works | — |
| history.end | works | works | — |
| shortcuts.run | works | works | — |
| shortcuts.focus | works | works | — |
| shortcuts.claim | works | works | — |
| commands.register | works | works | — |
| commands.trigger | works | works | — |
| overrides.register | works | works | — |
| overrides.unregister | works | works | — |
| overrides.resolve | works | works | — |
| overlay.set | works | works | — |
| overlay.clear | works | works | — |
| overlay.post | works | works | — |
| app.openSettings | works | works | — |
| people.list | works | works | — |
| clipboard.write | works | works | — |
| ui.notify | works | works | — |
| ui.openFrame | works | works | — |
| ui.theme | works | works | — |
| ui.closeFrame | works | works | — |
| person.get | works | works | — |
| app.badge | works | works | — |
| storage.get | works | works | — |
| storage.set | works | works | — |
| storage.remove | works | works | — |
| storage.keys | works | works | — |
| files.list | works | works | — |
| files.read | works | works | — |
| files.write | works | works | — |
| files.delete | works | works | — |
| files.move | works | works | — |
| files.mkdir | works | works | — |
| auth.connect | works | works | — |
| auth.token | works | works | — |
| auth.disconnect | works | works | — |
| auth.status | works | works | — |
| net.fetch | works | works | — |
| net.upload | works | works | — |
| net.read | works | works | — |
| net.cancel | works | works | — |
