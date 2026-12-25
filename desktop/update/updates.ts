// Finding and downloading a new version, on the server's side. The states and actions are those the update popup already
// speaks (`shared/ipc/updateState.ts`; a test holds the two in step), and the timing is the Electron app's: a first
// check 5 seconds after launch, then every 6 hours, a check from the menu, and "restart to update".
//
// The feed is one static JSON file, so any web host will do:
//
//   { "version": "1.5.0", "files": { "linux-x64": { "url": "stacki-1.5.0-linux-x64.tar.gz", "sha512": "<hex>",
//                                                  "signature": "<base64>" } } }
//
// Each entry is signed (signature.ts): the app carries the public key, so whoever can change the feed or the server it
// comes from still cannot make the app take an archive of their own. A version that was put in place and did not start
// is not offered again (desktop/launcher/applyUpdate.mts).
//
// The archive is a whole app folder. It is downloaded beside the one that runs, checked against the feed's hash, and
// unpacked; `desktop/launcher/applyUpdate.mts` puts it in place at the next launch.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { READY_FOLDER, readAppFolder, updateFolderOf } from '../bridge/appFolder.ts';
import { isRecord } from '../bridge/shellResult.ts';
import { rejectedVersion } from '../launcher/applyUpdate.mts';
import { isSignedUpdate } from './signature.ts';

export const UPDATE_TIMING = {
  firstCheckDelayMs: 5_000,
  checkIntervalMs: 6 * 60 * 60 * 1000,
  feedMsMax: 30_000,
} as const;

/** What an error popup has room for. */
const DETAIL_CHARS_MAX = 200;
const BYTES_PER_TENTH_OF_MEGABYTE = (1024 * 1024) / 10;

export interface DownloadProgress {
  readonly transferredBytes: number;
  readonly totalBytes: number | undefined;
  readonly percent: number;
}

export type UpdateState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'downloading'; readonly version: string | undefined; readonly progress: DownloadProgress }
  | { readonly kind: 'ready'; readonly version: string }
  | { readonly kind: 'notice'; readonly notice: 'latest' | 'development' | 'alreadyChecking'; readonly version: string }
  | { readonly kind: 'error'; readonly stage: 'check' | 'download'; readonly detail: string };

export interface UpdateEvent {
  readonly state: UpdateState;
  /** News to show even to a person who hid the popup; progress is not. */
  readonly reveal: boolean;
}

export interface UpdateFeed {
  readonly version: string;
  readonly url: string;
  readonly sha512: string;
}

/** What the feed of this build's system must be, and who must have signed it. */
export interface FeedExpectation {
  /** `linux-x64`, as the feed's `files` names it. */
  readonly platform: string;
  /** `app.json`'s `updateKey`; a build without one takes no update. */
  readonly publicKey: string | undefined;
}

export interface UpdatesHost {
  /** The installed app; undefined in a development run, which has nothing to replace. */
  readonly appFolder: string | undefined;
  readonly version: string;
  readonly feedUrl: string;
  readonly publicKey: string | undefined;
  readonly send: (event: UpdateEvent) => void;
  /** "Restart to update": `ShellSession.restart()`, then an orderly stop of the server. */
  readonly restart: () => void;
}

export interface Updates {
  /** The state a page that has just loaded starts from. */
  readonly current: () => UpdateState;
  readonly start: () => void;
  readonly stop: () => void;
  /** The menu's own check, which always answers. */
  readonly checkFromMenu: () => Promise<void>;
  readonly act: (action: 'install' | 'retry') => void;
}

export function createUpdates(host: UpdatesHost): Updates {
  let state: UpdateState = { kind: 'idle' };
  let checking: 'no' | 'yes' = 'no';
  let first: NodeJS.Timeout | undefined = undefined;
  let repeated: NodeJS.Timeout | undefined = undefined;

  const publish = (next: UpdateState, news: 'reveal' | 'quiet' = 'reveal'): void => {
    host.send({ state: next, reveal: news === 'reveal' });
  };
  const notice = (kind: 'latest' | 'development' | 'alreadyChecking'): void => publish({ kind: 'notice', notice: kind, version: host.version });
  const fail = (stage: 'check' | 'download', error: unknown): void => publish({ kind: 'error', stage, detail: detailOf(error) });

  const download = async (appFolder: string, feed: UpdateFeed): Promise<void> => {
    state = { kind: 'downloading', version: feed.version, progress: { transferredBytes: 0, totalBytes: undefined, percent: 0 } };
    publish(state);
    try {
      await stageUpdate(appFolder, feed, (progress) => {
        state = { kind: 'downloading', version: feed.version, progress };
        publish(state, 'quiet');
      });
      state = { kind: 'ready', version: feed.version };
      publish(state);
    } catch (error: unknown) {
      // Somebody watching the bar is told that it stopped; the next check starts over.
      state = { kind: 'idle' };
      fail('download', error);
    }
  };

  /** What a check found. Only the menu's check says so when it is nothing, or a failure. */
  const check = async (appFolder: string): Promise<'latest' | 'downloaded' | { readonly error: unknown }> => {
    checking = 'yes';
    try {
      const feed = await readFeed(host.feedUrl, { platform: `${process.platform}-${process.arch}`, publicKey: host.publicKey });
      if (!isNewer(feed.version, host.version) || feed.version === rejectedVersion(appFolder)) {
        return 'latest';
      }
      await download(appFolder, feed);
      return 'downloaded';
    } catch (error: unknown) {
      return { error };
    } finally {
      checking = 'no';
    }
  };

  const checkQuietly = async (appFolder: string): Promise<void> => {
    if (checking === 'yes' || state.kind !== 'idle') {
      return;
    }
    const outcome = await check(appFolder);
    if (typeof outcome === 'object') {
      console.warn('The update check failed:', outcome.error);
    }
  };

  const checkFromMenu = async (): Promise<void> => {
    if (host.appFolder === undefined) {
      notice('development');
      return;
    }
    if (state.kind !== 'idle') {
      publish(state);
      return;
    }
    if (checking === 'yes') {
      notice('alreadyChecking');
      return;
    }
    const outcome = await check(host.appFolder);
    if (outcome === 'latest') {
      notice('latest');
    } else if (typeof outcome === 'object') {
      fail('check', outcome.error);
    }
  };

  return {
    current: () => state,
    start: () => {
      const { appFolder } = host;
      if (appFolder !== undefined) {
        first = setTimeout(() => void checkQuietly(appFolder), UPDATE_TIMING.firstCheckDelayMs);
        repeated = setInterval(() => void checkQuietly(appFolder), UPDATE_TIMING.checkIntervalMs);
      }
    },
    stop: () => {
      clearTimeout(first);
      clearInterval(repeated);
    },
    checkFromMenu,
    act: (action) => {
      if (action === 'retry') {
        void checkFromMenu();
      } else if (state.kind === 'ready') {
        host.restart();
      }
    },
  };
}

export async function readFeed(feedUrl: string, expected: FeedExpectation): Promise<UpdateFeed> {
  const response = await fetch(feedUrl, { signal: AbortSignal.timeout(UPDATE_TIMING.feedMsMax) });
  if (!response.ok) {
    throw new Error(`the update feed answered ${response.status}`);
  }
  return parseFeed(await response.json(), feedUrl, expected);
}

export function parseFeed(input: unknown, feedUrl: string, { platform, publicKey }: FeedExpectation): UpdateFeed {
  const files = isRecord(input) ? input['files'] : undefined;
  const file = isRecord(files) ? files[platform] : undefined;
  if (!isRecord(input) || typeof input['version'] !== 'string' || !isRecord(file)) {
    throw new Error(`the update feed has no version for ${platform}`);
  }
  const { url, sha512, signature } = file;
  if (!/^\d+\.\d+\.\d+$/.test(input['version']) || typeof url !== 'string' || typeof sha512 !== 'string' || !/^[0-9a-f]{128}$/.test(sha512)) {
    throw new Error('the update feed is damaged');
  }
  if (publicKey === undefined) {
    throw new Error('this build carries no key to check an update with');
  }
  if (typeof signature !== 'string' || !isSignedUpdate(publicKey, { version: input['version'], platform, sha512 }, signature)) {
    throw new Error('the update is not signed by the key of this app');
  }
  const address = new URL(url, feedUrl);
  // The signature covers the hash, not the address: nothing is fetched over a connection somebody could read.
  if (address.protocol !== 'https:' && address.hostname !== '127.0.0.1') {
    throw new Error('the update is not on a secure address');
  }
  return { version: input['version'], url: address.href, sha512 };
}

/** Whether `candidate` is a later version than `current`; both are `major.minor.patch`. */
export function isNewer(candidate: string, current: string): boolean {
  const right = current.split('.').map(Number);
  for (const [index, left] of candidate.split('.').map(Number).entries()) {
    const other = right[index] ?? 0;
    if (left !== other) {
      return left > other;
    }
  }
  return false;
}

/** Downloads, checks and unpacks a version; it is complete once the ready folder exists. */
export async function stageUpdate(appFolder: string, feed: UpdateFeed, onProgress: (progress: DownloadProgress) => void): Promise<void> {
  const folder = updateFolderOf(appFolder);
  // Whatever is there is half of an earlier download, or a version that is now too old.
  fs.rmSync(folder, { recursive: true, force: true });
  const unpacked = path.join(folder, 'unpacked');
  fs.mkdirSync(unpacked, { recursive: true });
  try {
    const archive = path.join(folder, 'archive.tar.gz');
    const sha512 = await downloadTo(archive, feed.url, onProgress);
    if (sha512 !== feed.sha512) {
      throw new Error('the download does not match its checksum');
    }
    await unpack(archive, unpacked);
    const [name, ...others] = fs.readdirSync(unpacked);
    if (name === undefined || others.length > 0) {
      throw new Error('the download is not one app folder');
    }
    const next = readAppFolder(path.join(unpacked, name));
    if (!next.ok) {
      throw new Error(next.error);
    }
    if (next.value.version !== feed.version) {
      throw new Error(`the download holds version ${next.value.version}`);
    }
    fs.rmSync(archive);
    fs.renameSync(path.join(unpacked, name), path.join(folder, READY_FOLDER));
  } catch (error: unknown) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

async function downloadTo(file: string, url: string, onProgress: (progress: DownloadProgress) => void): Promise<string> {
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`the download answered ${response.status}`);
  }
  const length = Number(response.headers.get('content-length'));
  const totalBytes = Number.isSafeInteger(length) && length > 0 ? length : undefined;
  const hash = createHash('sha512');
  let transferredBytes = 0;
  let shown = '';
  const measured = async function* (chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of chunks) {
      hash.update(chunk);
      transferredBytes += chunk.length;
      // Rounded down: 100% is for when every byte is in.
      const percent = totalBytes === undefined ? 0 : Math.min(100, Math.floor((transferredBytes * 100) / totalBytes));
      const display = `${percent} ${Math.round(transferredBytes / BYTES_PER_TENTH_OF_MEGABYTE)}`;
      if (display !== shown) {
        shown = display;
        onProgress({ transferredBytes, totalBytes, percent });
      }
      yield chunk;
    }
  };
  await pipeline(chunksOf(response.body), measured, fs.createWriteStream(file));
  return hash.digest('hex');
}

/** Read by hand: the page's `ReadableStream` type, which this file is also checked under, cannot be iterated. */
async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    yield part.value;
  }
}

/** `tar` is part of macOS, of Windows since 10, and of every Linux that has a desktop. */
function unpack(archive: string, folder: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archive, '-C', folder], { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with ${String(code)}`))));
  });
}

function detailOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text.split('\n')[0] ?? '').slice(0, DETAIL_CHARS_MAX);
}
