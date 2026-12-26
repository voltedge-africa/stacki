// `webstudio connect`: a sign-in link for one more browser, from every Webstudio server that runs on this computer.
//
// A server's first link is printed where it starts and works once. A second browser needs another, and a server that
// runs as a service printed its first where nobody was looking. The servers are found the way a later launch finds
// them, by what only the person can read in the data folder (`bridge/instanceRecord.ts`): the window's server by the
// lock file, a windowless one by its own record. Each is asked over HTTP and answers with a link (`LINK_ROUTE`).
//
// A server that other computers may open (the settings file's `host`) names itself in its link by the name they use,
// and `connect` then also prints what another computer's desktop app needs in its own settings file: the server's
// address and the key that proves the app to it. The same call, from that app, is how it gets its window's link.

import * as fs from 'node:fs';
import { lockFileIn, parseInstanceRecord, readServerRecords } from '../bridge/instanceRecord.ts';
import { isLoopbackUrl, LINK_ROUTE, parseLinkAnswer } from '../bridge/launchProtocol.ts';
import { readClientKey } from '../bridge/settingsFile.ts';
import { isRunning } from '../bridge/processes.ts';

/** How long a server has to answer. It only reads a token it holds in memory, so one that takes longer hangs. */
const ANSWER_MS_MAX = 5_000;
/** A link is an address and a token: an answer longer than this is not ours. */
const ANSWER_BYTES_MAX = 4 * 1024;

export interface RunningServer {
  readonly what: 'the desktop app' | 'the server with no window';
  readonly origin: string;
  readonly handOffToken: string;
}

/** A server to ask for a link: where it answers, and the hand-off token or the client key that proves the caller. */
export interface LinkSource {
  readonly origin: string;
  readonly handOffToken: string;
}

/** The servers that run on this data folder: the window's first, then the windowless ones by port. */
export function runningServers(dataFolder: string): readonly RunningServer[] {
  const found: RunningServer[] = [];
  try {
    const lock = parseInstanceRecord(fs.readFileSync(lockFileIn(dataFolder), 'utf8'));
    if (lock?.state === 'running' && isRunning(lock.server)) {
      found.push({ what: 'the desktop app', origin: lock.origin, handOffToken: lock.handOffToken });
    }
  } catch {
    // No lock file: no window is open.
  }
  for (const record of readServerRecords(dataFolder)) {
    if (isRunning(record.server)) {
      found.push({ what: 'the server with no window', origin: record.origin, handOffToken: record.handOffToken });
    }
  }
  return found;
}

/** The link a server gives, or undefined when it does not answer as ours does. */
export async function askForLink(server: LinkSource): Promise<string | undefined> {
  try {
    const response = await fetch(`${server.origin}${LINK_ROUTE}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.handOffToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(ANSWER_MS_MAX),
    });
    // Read whole only when it says it is small: a link is an address and a token.
    const text = response.ok && Number(response.headers.get('content-length')) <= ANSWER_BYTES_MAX ? await response.text() : undefined;
    return text === undefined ? undefined : parseLinkAnswer(text);
  } catch {
    // Nothing there, a name that does not resolve, or no answer in time.
    return undefined;
  }
}

/** Prints a link for each running server; the exit code says whether there was one. */
export async function connect(dataFolder: string, print: (line: string) => void): Promise<number> {
  const servers = runningServers(dataFolder);
  if (servers.length === 0) {
    print('Webstudio is not running. Start it with `webstudio`, or its service with `systemctl --user start webstudio`.');
    return 1;
  }
  let given = 0;
  for (const server of servers) {
    const link = await askForLink(server);
    if (link === undefined) {
      print(`${server.what} at ${server.origin} did not answer.`);
    } else {
      given += 1;
      const reachable = !isLoopbackUrl(link);
      print(`Open this link in a browser${reachable ? '' : ' on this computer'} to sign it in to ${server.what} (it works once):\n\n  ${link}\n`);
      const key = reachable ? readClientKey(dataFolder) : undefined;
      if (key !== undefined) {
        print(
          `For the desktop app on another computer, put these two lines in its settings file (webstudio settings):\n\n  server = "${new URL(link).origin}"\n  key = "${key}"\n`,
        );
      }
    }
  }
  return given > 0 ? 0 : 1;
}
