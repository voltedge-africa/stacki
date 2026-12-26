import { PublishingAccount } from '../project/publishAccount';
import { publishingRepositories } from '../project/publishRepositories';
import * as Effect from 'effect/Effect';
import { publishingDiscovery } from '../project/publishDiscovery';
import { ensureToolPath } from '../lib/nodeTools';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import type { MainHost } from './mainHost';
import { DesktopPublisher } from '../project/publisher';
import { publishAvailability } from '../project/publishAvailability';
import { readProjectMetadata } from '../project/projectMetadata';
import { findProjectSiteURL } from '../project/publishSite';
import { translateMain } from '../lib/mainLocale';
import { setUpWorkerHosting } from '../project/publishWorkerSetup';
import { createNetlifySite } from '../project/publishNetlify';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import {
  PRODUCTION_LINK,
  type CustomPublishRequest,
  type CustomPublishResult,
  type DeployLinkState,
  type DeployLinkStates,
} from '../../shared/properties/publishDeployLink';
import type { DestinationId } from '../../shared/properties/publishDestinations';
import { err, type Result } from '../../shared/core/result';
import type { DeployLinkStore } from '../project/deployLinkStore';
import { packageScripts } from '../project/publishCustom';
import { workerEnvironments } from '../project/publishDestinationWorker';
import { readPublishDestinations } from '../project/publishDestination';

export function registerPublishHandlers(host: Pick<MainHost, 'ipcMain' | 'assertInProject'>, deployLinks: DeployLinkStore): void {
  const publisher = new DesktopPublisher(undefined, { deployLinks });
  const account = new PublishingAccount();
  host.ipcMain.handle('publish:discover', async (_event, input) => {
    const project = root(input.projectPath);
    await ensureToolPath();
    return Effect.runPromise(publishingDiscovery(project, input.request));
  });
  const root = (projectPath: string) => {
    const canonical = realpathSync(projectPath);
    host.assertInProject(path.join(canonical, '.webstudio', 'publish.json'));
    return canonical;
  };
  host.ipcMain.handle('publish:account', (_event, input) => account.request(root(input.projectPath), input.request));
  host.ipcMain.handle('publish:repository', async (_event, input) => {
    const project = root(input.projectPath);
    await ensureToolPath();
    if (input.request.action !== 'list' && publisher.state(project).kind === 'running') {
      return { ok: false, error: translateMain('error.publish.repositoriesBusy') };
    }
    return publishingRepositories(project, input.request);
  });
  host.ipcMain.handle('publish:workerSetup', async (_event, input) => {
    const project = root(input.projectPath);
    await ensureToolPath();
    // Setup may change the site's dependencies; it must not race a publish that is building them.
    if (publisher.state(project).kind === 'running') {
      return { kind: 'failed', ...described('publish.worker.setup.busy') };
    }
    return setUpWorkerHosting(project, input.worker);
  });
  host.ipcMain.handle('publish:netlifySite', async (_event, input) => {
    const project = root(input.projectPath);
    await ensureToolPath();
    return createNetlifySite(project, input.site);
  });
  host.ipcMain.handle('publish:custom', (_event, input) => Effect.runPromise(customPublishRequest(root(input.projectPath), input.request, deployLinks)));
  host.ipcMain.handle('publish:start', (_event, input) => publisher.start(root(input.projectPath), input.target, input.commitMessage));
  host.ipcMain.handle('publish:state', (_event, projectPath) => publisher.report(root(projectPath)));
  host.ipcMain.handle('publish:stop', (_event, input) => publisher.stop(input.run));
  host.ipcMain.handle('publish:background', (_event, openProject) => publisher.background(typeof openProject === 'string' ? root(openProject) : undefined));
  host.ipcMain.handle('publish:dismiss', (_event, input) => publisher.dismiss(input.run));
  host.ipcMain.handle('publish:availability', (_event, projectPath) => Effect.runPromise(publishAvailability(root(projectPath))));
  host.ipcMain.handle('publish:siteURL', async (_event, projectPath) => {
    const project = root(projectPath);
    await ensureToolPath();
    return Effect.runPromise(publishedSite(project));
  });
}

// URL discovery is independent of the local status check, which must stay responsive offline. Whatever keeps the
// address from being found, there is none to show.
function publishedSite(project: string): Effect.Effect<string | undefined> {
  return Effect.suspend(() => {
    const metadata = readProjectMetadata(project, 'publish');
    return metadata.ok ? findProjectSiteURL(project, metadata.value.source) : Effect.succeed(undefined);
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));
}

// Nothing here sends or runs anything: it lists the site's script and environment names and keeps deploy links. Only a publish uses either.
const customPublishRequest = Effect.fnUntraced(function* (
  project: string,
  request: CustomPublishRequest,
  deployLinks: DeployLinkStore,
): Effect.fn.Return<CustomPublishResult> {
  ensureToolPath();
  const changed = request.action === 'read' ? undefined : yield* changeDeployLink(project, request, deployLinks);
  if (changed !== undefined && !changed.ok) {
    return { kind: 'failed', ...changed.error };
  }
  return {
    kind: 'ready',
    scripts: yield* packageScripts(project),
    environments: yield* workerEnvironments(project),
    links: yield* deployLinkStates(project, deployLinks),
  };
});

/** The saved destinations' ids. An unreadable file names none: its destinations cannot be edited or published. */
function destinationIds(project: string): readonly DestinationId[] {
  try {
    return readPublishDestinations(project).destinations.map((destination) => destination.id);
  } catch {
    return [];
  }
}

// The link store speaks Promise; what it rejects with is a fault and rejects the request, as before.
function changeDeployLink(
  project: string,
  request: Exclude<CustomPublishRequest, { readonly action: 'read' }>,
  deployLinks: DeployLinkStore,
): Effect.Effect<Result<undefined, Described>> {
  return Effect.suspend(() => {
    if (request.action === 'removeLink') {
      // A removed destination is no longer in the file, and its link must still be removable.
      return Effect.succeed(deployLinks.remove(project, request.destination));
    }
    const ids = destinationIds(project);
    // Only production and saved destinations keep links, so a project's links stay bounded.
    if (request.destination !== PRODUCTION_LINK && !ids.includes(request.destination)) {
      return Effect.succeed(err(described('publish.destination.error.notSetUp')));
    }
    return Effect.promise(() => deployLinks.save(project, request.link, request.destination, ids));
  });
}

const deployLinkStates = Effect.fnUntraced(function* (project: string, deployLinks: DeployLinkStore): Effect.fn.Return<DeployLinkStates> {
  const destinations: [DestinationId, DeployLinkState][] = [];
  for (const id of destinationIds(project)) {
    destinations.push([id, yield* Effect.promise(() => deployLinks.state(project, id))]);
  }
  return {
    production: yield* Effect.promise(() => deployLinks.state(project, PRODUCTION_LINK)),
    destinations: Object.fromEntries(destinations),
    unsaved: deployLinks.unsavedState(),
  };
});
