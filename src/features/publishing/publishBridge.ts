import { parsedPayload } from '../../ipc/payloads';
import type { PublishRequestTarget } from '../../../shared/properties/publishDestinations';
import { parseBackgroundPublish, parseDesktopPublishState, type PublishRunId } from '../../../shared/properties/publishState';
import { parsePublishAvailability, type PublishAvailability } from '../../../shared/properties/publishState';
import type { Result } from '../../../shared/core/result';
import { parsePublishedSiteURL } from '../../../shared/properties/publishSite';
import { publishedSiteURL } from '../../ipc/publishSiteHost';

export async function readPublishedSiteURL(projectPath: string): Promise<string | undefined> {
  const input = await parsedPayload('publish:siteURL', projectPath);
  let response: unknown;
  try {
    response = await publishedSiteURL(input);
  } catch {
    return undefined;
  }
  return response === undefined ? undefined : parsePublishedSiteURL(response);
}

export async function readPublishAvailability(projectPath: string): Promise<Result<PublishAvailability, string>> {
  const input = await parsedPayload('publish:availability', projectPath);
  let response: unknown;
  try {
    response = await window.avb.publishAvailability(input);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  // Contract violations stay loud; only a transport failure means unavailable status.
  return { ok: true, value: parsePublishAvailability(response) };
}

export async function startPublish(projectPath: string, target: PublishRequestTarget, commitMessage?: string) {
  const input = await parsedPayload('publish:start', { projectPath, target, commitMessage });
  return parseDesktopPublishState(await window.avb.publishStart(input));
}

export async function readPublishState(projectPath: string) {
  const input = await parsedPayload('publish:state', projectPath);
  return parseDesktopPublishState(await window.avb.publishState(input));
}

/** Stops that run. A stale id changes nothing and answers idle. */
export async function stopPublish(run: PublishRunId) {
  const input = await parsedPayload('publish:stop', { run });
  return parseDesktopPublishState(await window.avb.publishStop(input));
}

/** The publish of a project other than the open one. */
export async function readBackgroundPublish(openProject: string | undefined) {
  // Asked by the start screen on its own: a path or nothing, so no parser is fetched for it.
  return parseBackgroundPublish(await window.avb.publishBackground(openProject));
}

/** Says a finished run's outcome has been read. */
export async function dismissPublish(run: PublishRunId) {
  const input = await parsedPayload('publish:dismiss', { run });
  return parseDesktopPublishState(await window.avb.publishDismiss(input));
}
