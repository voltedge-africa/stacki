// The bodies of apps' requests on their way (shared/properties/appNet.ts), one store for Desktop's main process and
// the Studio server. A request body arrives a chunk at a time and is kept in a file, not in memory, from which it is
// sent, and sent again after a redirect that asks for it. A response body stays with its connection and is read from
// it only when the app asks, so the sender is slowed to the app's pace. Each belongs to the app that made it, and one
// left alone for streamIdleMs is let go.
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assert } from '../../shared/core/assert';
import { APP_NET_LIMITS, type AppNetStreamAnswer, type AppNetStreamOperation } from '../../shared/properties/appNet';

export interface NetChunk {
  readonly bytes: Uint8Array;
  readonly done: boolean;
}

/** A response body still on its connection, handed out a chunk at a time. */
export class NetDownload {
  private kept = new Uint8Array();
  private ended = false;
  private turn: Promise<unknown> = Promise.resolve();

  public constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
    private readonly abort: AbortController,
    private readonly timeoutMs: number,
  ) {
    this.ended = reader === undefined;
  }

  /** At most a chunk: what has arrived, waiting for some when nothing has. */
  public next(): Promise<NetChunk> {
    return this.inTurn(async () => {
      if (this.kept.length === 0) {
        await this.receive();
      }
      return this.hand();
    });
  }

  /** A whole chunk, or all that is left: whether the body fits one is then known. */
  public first(): Promise<NetChunk> {
    return this.inTurn(async () => {
      // One byte past the chunk says there is more; each turn receives at least one byte or ends.
      while (!this.ended && this.kept.length <= APP_NET_LIMITS.chunkBytes) {
        await this.receive();
      }
      return this.hand();
    });
  }

  public cancel(): void {
    this.ended = true;
    this.kept = new Uint8Array();
    this.abort.abort();
    void this.reader?.cancel().catch(() => undefined);
  }

  private inTurn(step: () => Promise<NetChunk>): Promise<NetChunk> {
    const taken = this.turn.then(step, step);
    this.turn = taken;
    return taken;
  }

  private async receive(): Promise<void> {
    if (this.ended || this.reader === undefined) {
      return;
    }
    const timer = setTimeout(() => this.abort.abort(), this.timeoutMs);
    try {
      const { value, done } = await this.reader.read();
      if (done) {
        this.ended = true;
      } else {
        this.kept = this.kept.length === 0 ? Uint8Array.from(value) : Buffer.concat([this.kept, value]);
      }
    } catch (error: unknown) {
      this.cancel();
      throw new Error(`The answer stopped part way: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
    } finally {
      clearTimeout(timer);
    }
  }

  private hand(): NetChunk {
    const bytes = this.kept.subarray(0, APP_NET_LIMITS.chunkBytes);
    this.kept = this.kept.slice(bytes.length);
    return { bytes, done: this.ended && this.kept.length === 0 };
  }
}

export interface NetUpload {
  readonly body: Blob;
  /** The request is over: the file goes. */
  readonly discard: () => void;
}

export interface AppNetStreams {
  /** Keeps a response body to be read by the id answered. */
  readonly keep: (appId: string, download: NetDownload) => string;
  /** Takes an uploaded body to send it. */
  readonly take: (appId: string, upload: string) => Promise<NetUpload>;
  readonly run: (appId: string, operation: AppNetStreamOperation) => Promise<AppNetStreamAnswer>;
}

type Held = { readonly appId: string } & ({ readonly kind: 'upload'; readonly file: string } | { readonly kind: 'download'; readonly download: NetDownload });

/** `folder` is where uploaded bodies wait: emptied of nothing here, so give one that is this server's own. */
export function createAppNetStreams(folder: () => string): AppNetStreams {
  const held = new Map<string, Held>();
  const idle = new Map<string, ReturnType<typeof setTimeout>>();
  const rest = (id: string): void => {
    clearTimeout(idle.get(id));
    idle.delete(id);
  };

  const letGo = (id: string): void => {
    const entry = held.get(id);
    if (entry === undefined) {
      return;
    }
    held.delete(id);
    rest(id);
    if (entry.kind === 'upload') {
      fs.rmSync(entry.file, { force: true });
    } else {
      entry.download.cancel();
    }
  };
  const touch = (id: string): void => {
    rest(id);
    const timer = setTimeout(() => letGo(id), APP_NET_LIMITS.streamIdleMs);
    timer.unref?.();
    idle.set(id, timer);
  };
  const owned = (appId: string, id: string): Held => {
    const entry = held.get(id);
    // Another app's is as unknown as one that never was.
    if (entry === undefined || entry.appId !== appId) {
      throw new Error('That body is not there any more');
    }
    touch(id);
    return entry;
  };
  const add = (id: string, entry: Held): string => {
    held.set(id, entry);
    touch(id);
    return id;
  };

  const upload = (appId: string, id: string | undefined, chunk: string): AppNetStreamAnswer => {
    const bytes = Buffer.from(chunk, 'base64');
    if (id !== undefined) {
      const entry = owned(appId, id);
      assert(entry.kind === 'upload', 'An upload is added to');
      fs.appendFileSync(entry.file, bytes);
      return { kind: 'upload', upload: id };
    }
    const made = randomUUID();
    fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
    const file = path.join(folder(), made);
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    return { kind: 'upload', upload: add(made, { appId, kind: 'upload', file }) };
  };

  return {
    keep: (appId, download) => add(randomUUID(), { appId, kind: 'download', download }),
    take: async (appId, id) => {
      const entry = owned(appId, id);
      if (entry.kind !== 'upload') {
        throw new Error('That is not an upload');
      }
      // The request's now: not to be added to, and not to run out while it is being sent.
      rest(id);
      held.delete(id);
      return { body: await fs.openAsBlob(entry.file), discard: () => fs.rmSync(entry.file, { force: true }) };
    },
    run: async (appId, operation) => {
      switch (operation.kind) {
        case 'upload':
          return upload(appId, operation.upload, operation.chunk);
        case 'read': {
          const entry = owned(appId, operation.stream);
          if (entry.kind !== 'download') {
            throw new Error('That is not a response');
          }
          const { bytes, done } = await entry.download.next();
          if (done) {
            letGo(operation.stream);
          }
          return { kind: 'read', body: Buffer.from(bytes).toString('base64'), done };
        }
        case 'cancel':
          if (held.get(operation.stream)?.appId === appId) {
            letGo(operation.stream);
          }
          return { kind: 'cancel' };
        default: {
          const exhaustive: never = operation;
          return exhaustive;
        }
      }
    },
  };
}
