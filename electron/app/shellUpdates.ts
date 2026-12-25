// The desktop app's updates, as the server holds them until there is something to do (desktop/README.md, "Updates").
//
// Only this stub is loaded at start. The finding and downloading of a version (desktop/update/updates.ts) is read a few
// seconds later, or when the person asks from the menu, and only in a build that can take an update: one whose
// `app.json` names both the feed and the key its entries are signed with. It then looks once, and once a day.
import { readAppFolder } from '../../desktop/bridge/appFolder';
import type { UpdateEvent, Updates } from '../../desktop/update/updates';
import type { UpdateState } from '../../shared/ipc/updateState';

/** Long enough for the first window to be on screen before anything is fetched. */
const FIRST_CHECK_DELAY_MS = 5_000;

export interface ShellUpdatesOptions {
  /** The installed app; undefined for a server nobody installed, which has nothing to replace. */
  readonly appFolder: string | undefined;
  readonly version: string;
  readonly send: (event: UpdateEvent) => void;
  /** "Restart to update". */
  readonly restart: () => void;
  readonly log: (line: string) => void;
  /** Runs `task` once after `delayMs`; answers what cancels it. */
  readonly schedule: (task: () => void, delayMs: number) => () => void;
  /** Reads the updater's module; `import` of it, which a suite replaces to see that nothing else was loaded. */
  readonly load: () => Promise<{ readonly createUpdates: typeof import('../../desktop/update/updates').createUpdates }>;
}

export interface ShellUpdates {
  readonly current: () => UpdateState;
  readonly act: (action: 'install' | 'retry') => void;
  readonly start: () => void;
  readonly stop: () => void;
}

export function createShellUpdates(options: ShellUpdatesOptions): ShellUpdates {
  const configured = configurationOf(options.appFolder);
  let updates: Promise<Updates> | undefined = undefined;
  let loaded: Updates | undefined = undefined;
  let cancel: () => void = () => undefined;
  let stopped = false;

  const make = (): Promise<Updates> | undefined => {
    if (configured === undefined) {
      return undefined;
    }
    updates ??= options.load().then(({ createUpdates }) => {
      loaded = createUpdates({ ...configured, send: options.send, restart: options.restart });
      return loaded;
    });
    return updates;
  };
  const withUpdates = (run: (made: Updates) => void): void => {
    void make()
      ?.then(run)
      .catch((error: unknown) => options.log(`[updates] the updater could not be started: ${String(error)}`));
  };

  return {
    current: () => loaded?.current() ?? { kind: 'idle' },
    act: (action) => {
      if (configured === undefined) {
        options.send({ state: { kind: 'notice', notice: 'development', version: options.version }, reveal: true });
        return;
      }
      withUpdates((made) => made.act(action));
    },
    start: () => {
      if (options.appFolder !== undefined && configured === undefined) {
        options.log('[updates] this build takes no updates: its app.json does not name both an update feed and a key');
      }
      if (configured !== undefined) {
        cancel = options.schedule(() => {
          withUpdates((made) => {
            if (!stopped) {
              made.start();
            }
          });
        }, FIRST_CHECK_DELAY_MS);
      }
    },
    stop: () => {
      stopped = true;
      cancel();
      loaded?.stop();
    },
  };
}

function configurationOf(
  appFolder: string | undefined,
): { readonly appFolder: string; readonly feedUrl: string; readonly publicKey: string; readonly version: string } | undefined {
  if (appFolder === undefined) {
    return undefined;
  }
  const app = readAppFolder(appFolder);
  if (!app.ok || app.value.updateFeed === undefined || app.value.updateKey === undefined) {
    return undefined;
  }
  // The installed app's own number is what a newer one has to beat: it is what the feed replaces.
  return { appFolder, feedUrl: app.value.updateFeed, publicKey: app.value.updateKey, version: app.value.version };
}
