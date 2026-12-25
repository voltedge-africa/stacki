// The Chrome DevTools protocol over a pair of pipes (`--remote-debugging-pipe`): JSON messages ended by a zero byte.
// Only what headlessBrowser.ts needs: commands with their answers, and events.
//
// Pipes and not a port, for two reasons. Nobody else on the computer can reach them, while a debugging port gives any
// local program the browser. And the browser ends itself when they close, so it cannot outlive this process, however
// this process ends.
import type { Readable, Writable } from 'node:stream';
import { assert } from '../../../shared/core/assert';
import { toRecord } from '../../../shared/core/record';
import { hostWords } from '../hostWords';

export type DevtoolsParameters = Readonly<Record<string, unknown>>;

export interface DevtoolsEvent {
  readonly method: string;
  /** The page it is about; undefined for the browser itself. */
  readonly session: string | undefined;
  readonly parameters: DevtoolsParameters;
}

interface Waiting {
  readonly session: string | undefined;
  readonly resolve: (result: DevtoolsParameters) => void;
  readonly reject: (error: Error) => void;
}

const MESSAGE_END = 0;

export class DevtoolsPipe {
  private readonly waiting = new Map<number, Waiting>();
  private readonly listeners = new Set<(event: DevtoolsEvent) => void>();
  private next = 1;
  private partial: Buffer[] = [];
  private closed: Error | undefined;

  constructor(
    private readonly output: Writable,
    input: Readable,
  ) {
    input.on('data', (chunk: Buffer) => this.receive(chunk));
    input.on('error', () => this.close(hostWords('error.server.browserEnded')));
    input.on('close', () => this.close(hostWords('error.server.browserEnded')));
    output.on('error', () => this.close(hostWords('error.server.browserEnded')));
  }

  /** Sends a command; rejects with the browser's own words, or when the browser or the page goes before it answers. */
  send(method: string, parameters: DevtoolsParameters = {}, session?: string): Promise<DevtoolsParameters> {
    if (this.closed !== undefined) {
      return Promise.reject(this.closed);
    }
    const id = this.next;
    this.next += 1;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { session, resolve, reject });
      this.output.write(`${JSON.stringify({ id, method, params: parameters, ...(session === undefined ? {} : { sessionId: session }) })}\0`);
    });
  }

  /** Returns the function that stops listening. */
  onEvent(listener: (event: DevtoolsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every command still waiting is rejected, and so is every later one. */
  close(reason: string): void {
    this.closed ??= new Error(reason);
    this.output.destroy();
    this.rejectWaiting(this.closed, () => true);
  }

  /** The commands a page will not answer any more. */
  loseSession(session: string, reason: string): void {
    this.rejectWaiting(new Error(reason), (waiting) => waiting.session === session);
  }

  private rejectWaiting(error: Error, applies: (waiting: Waiting) => boolean): void {
    for (const [id, waiting] of [...this.waiting]) {
      if (applies(waiting)) {
        this.waiting.delete(id);
        waiting.reject(error);
      }
    }
  }

  // A screenshot arrives in hundreds of pieces, so they are joined once, when its end has come.
  private receive(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(MESSAGE_END); end >= 0; end = chunk.indexOf(MESSAGE_END, start)) {
      this.partial.push(chunk.subarray(start, end));
      const message = Buffer.concat(this.partial).toString('utf8');
      this.partial = [];
      start = end + 1;
      this.take(JSON.parse(message));
    }
    if (start < chunk.length) {
      this.partial.push(chunk.subarray(start));
    }
  }

  private take(input: unknown): void {
    const message = toRecord(input);
    assert(message !== undefined, 'devtoolsPipe: a message is an object');
    const { id, method } = message;
    if (typeof id === 'number') {
      const waiting = this.waiting.get(id);
      this.waiting.delete(id);
      const failure = toRecord(message['error']);
      if (failure === undefined) {
        waiting?.resolve(toRecord(message['result']) ?? {});
      } else {
        waiting?.reject(new Error(String(failure['message'])));
      }
      return;
    }
    if (typeof method === 'string') {
      const session = message['sessionId'];
      const event = { method, session: typeof session === 'string' ? session : undefined, parameters: toRecord(message['params']) ?? {} };
      this.listeners.forEach((listener) => listener(event));
    }
  }
}
