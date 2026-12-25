// The server's side of the editor's rest (src/features/pageRest): each page session's record, held in memory while its
// page process is gone, and the word that brings a resting page back. No size is set on a record (AGENTS.md rule 11).
//
// A record ends when its page takes it. One whose page never returns (a tab closed while resting) is held until the
// server ends: it is that session's work, and there is one per page session that rested.
import type { RestRecord } from '../../shared/ipc/restRecord';

export interface RestKeeper {
  /** Given once by the server as it starts listening. */
  readonly attach: (server: RestServer) => void;
  readonly server: () => RestServer | undefined;
  readonly keep: (id: string, record: RestRecord) => void;
  readonly take: (id: string) => RestRecord | undefined;
  /** What the resting page of `id` shows, without taking the record. */
  readonly peek: (id: string) => RestRecord | undefined;
  /** Something the editor has to handle: every resting page goes back to it. */
  readonly wake: () => void;
  /** Whether the resting page of `id` has been heard from, or has nothing left to show. */
  readonly greeted: (id: string) => boolean;
  /** Calls `answer` once `id` is to go back, at once when that was said already. Returns the leave. */
  readonly onWake: (id: string, answer: () => void) => () => void;
}

/** What only a server has: where its resting page is, and what the page asking runs in. Absent under Electron. */
interface RestServer {
  readonly restingAddress: (id: string) => string;
  /** The editor's own address, as it comes back for `id`. */
  readonly returnAddress: (id: string) => string;
  /** Whether the page asking is the desktop shell's own window, whose process a fresh one can replace. */
  readonly askedByShell: () => boolean;
}

interface Kept {
  readonly record: RestRecord;
  woken: boolean;
  greeted: boolean;
  readonly waiting: Set<() => void>;
}

export function createRestKeeper(): RestKeeper {
  const sessions = new Map<string, Kept>();
  let attached: RestServer | undefined = undefined;
  return {
    attach: (server) => {
      attached = server;
    },
    server: () => attached,
    keep: (id, record) => {
      sessions.set(id, { record, woken: false, greeted: false, waiting: new Set() });
    },
    take: (id) => {
      const kept = sessions.get(id);
      sessions.delete(id);
      return kept?.record;
    },
    peek: (id) => sessions.get(id)?.record,
    wake: () => {
      for (const kept of sessions.values()) {
        kept.woken = true;
        // A copy: an answer leaves as it is given.
        for (const answer of [...kept.waiting]) {
          kept.waiting.delete(answer);
          answer();
        }
      }
    },
    greeted: (id) => sessions.get(id)?.greeted ?? true,
    onWake: (id, answer) => {
      const kept = sessions.get(id);
      // The resting page's request for this word is its greeting: it has loaded.
      if (kept !== undefined) {
        kept.greeted = true;
      }
      // Nothing held for this page (the server was started again): the editor is where it belongs.
      if (kept === undefined || kept.woken) {
        answer();
        return () => undefined;
      }
      kept.waiting.add(answer);
      return () => {
        kept.waiting.delete(answer);
      };
    },
  };
}
