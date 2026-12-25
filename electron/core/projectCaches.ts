// What the modules keep for the project that is open, let go when it closes (openspec client-weight 5.2). Each is keyed
// by a path or a name inside one project, and left alone it stayed for the server's whole life: file texts, types,
// schemas, sheets and feeds, and undo steps of a page that no longer exists. A new project reads its own.
//
// One list, not a registry modules add themselves to: what closing a project lets go is read here.
import type { ProjectCache } from '../lib/projectCache';
import { studioTypesCache } from '../content/sanityStudioTypes';
import { payloadSchemaCache } from '../content/payloadSchema';
import { buildCheckCache } from '../content/sources/buildCheck';
import { feedReadCache } from '../content/sources/feed/feedSourceService';
import { sheetReadCache } from '../content/sources/sheet/sheetSourceService';
import { sourceStepCache } from '../content/sources/sourceSteps';
import { appFolderCache } from '../project/appScan';
import { breakpointCache } from '../project/breakpointSync';
import { packageSearchCache } from '../properties/selectorUsageFiles';

export const PROJECT_CACHES = {
  appFolders: appFolderCache,
  breakpoints: breakpointCache,
  buildChecks: buildCheckCache,
  feedReads: feedReadCache,
  packageSearches: packageSearchCache,
  payloadSchemas: payloadSchemaCache,
  sheetReads: sheetReadCache,
  sourceSteps: sourceStepCache,
  studioTypes: studioTypesCache,
} as const satisfies Record<string, ProjectCache>;
