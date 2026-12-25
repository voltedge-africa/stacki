// The server's questions to the person, put to a page (shared/ipc/hostAsks.ts): the pickers, notices and clipboard a
// program with a window has itself. The page that made the call being answered is asked, so a person who pressed
// "Upload" in one tab is not shown the picker in another; a question no call led to (a notice at the start) goes to
// the page that was heard from last.
//
// Every wait ends: with the page's answer, or when the page it was put to has gone, which is a person who closed the
// picker with the window it was in.
import { randomUUID } from 'node:crypto';
import type { HostAnswer, HostAsk, NoticeQuestion, PickQuestion } from '../../shared/ipc/hostAsks';

/** A page that can be asked: one connection (electron/http/pageChannels.ts). */
export interface AskablePage {
  readonly ask: (question: HostAsk) => void;
  /** Runs `listener` once when the page has gone; answers what stops the listening. */
  readonly onGone: (listener: () => void) => () => void;
}

export interface PageAsks {
  readonly pick: (question: Omit<PickQuestion, 'id'>) => Promise<HostAnswer>;
  readonly notice: (question: Omit<NoticeQuestion, 'id'>) => Promise<HostAnswer>;
  readonly copy: (text: string) => Promise<HostAnswer>;
  readonly open: (url: string) => Promise<HostAnswer>;
  /** A page's answer; false when nothing waits for it any more. */
  readonly answer: (id: string, answer: HostAnswer) => boolean;
}

/** What a question gets when there is no page to put it to. */
const NOBODY: HostAnswer = { kind: 'failed', message: 'No page is connected to ask.' }; // i18n-ignore: logged by the caller, never drawn.

export function createPageAsks(page: () => AskablePage | undefined): PageAsks {
  // Ends: a question leaves when it is answered or its page goes.
  const waiting = new Map<string, (answer: HostAnswer) => void>();
  const put = (make: (id: string) => HostAsk): Promise<HostAnswer> => {
    const asked = page();
    if (asked === undefined) {
      return Promise.resolve(NOBODY);
    }
    const id = randomUUID();
    return new Promise((resolve) => {
      const stopListening = asked.onGone(() => settle({ kind: 'dismissed' }));
      const settle = (answer: HostAnswer): void => {
        if (waiting.delete(id)) {
          stopListening();
          resolve(answer);
        }
      };
      waiting.set(id, settle);
      asked.ask(make(id));
    });
  };
  return {
    pick: (question) => put((id) => ({ kind: 'pick', id, ...question })),
    notice: (question) => put((id) => ({ kind: 'notice', id, ...question })),
    copy: (text) => put((id) => ({ kind: 'copy', id, text })),
    open: (url) => put((id) => ({ kind: 'open', id, url })),
    answer: (id, answer) => {
      const settle = waiting.get(id);
      settle?.(answer);
      return settle !== undefined;
    },
  };
}
