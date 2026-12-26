// Shows what the server asks of the person where there is no window of its own to ask in: a browser's page
// (shared/ipc/hostAsks.ts). Mounted once, on the start screen and in a project alike, and only by a page the server
// serves; Electron's window has the system's own dialogs and is never asked.
//
// The dialogs are a chunk of their own, fetched with the first question: the start screen is small and most visits
// never open a picker.
import { useEffect, useState, type ComponentType } from 'react';
import type { HostAnswer } from '../../../shared/ipc/hostAsks';
import { importWithMessages } from '../../lib/i18n/desktopCatalogs';
import { failureText } from '../../lib/failureText';
import { copyText } from '../../ui/copyText';
import { useStoreSelector } from '../../ui/createStore';
import { reportErrorToast } from '../../ui/errorNotices';
import { answerHostAsk, subscribeHostAsks } from './hostAskBridge';
import { askPerson, dropQuestion, hostQuestions, type OpenQuestion } from '../../ui/hostQuestions';

const firstOf = (questions: readonly OpenQuestion[]): OpenQuestion | undefined => questions[0];

type Dialog = ComponentType<{ readonly question: OpenQuestion }>;

/** A new tab with `url`, or `failed` where the browser took it for a pop-up: the server then opens it itself. */
function openBeside(url: string): HostAnswer {
  // Opened empty first: with `noopener` the browser would not say whether it opened at all.
  const opened = window.open('', '_blank');
  if (opened === null) {
    // i18n-ignore: read by the server only, which then opens the page another way.
    return { kind: 'failed', message: 'The browser did not open a new tab.' };
  }
  // oxlint-disable-next-line webstudio/no-null -- the browser disowns an opener for null and nothing else.
  opened.opener = null;
  opened.location.href = url;
  return { kind: 'opened' };
}

export function HostAskHost() {
  const [Dialog, setDialog] = useState<Dialog | undefined>(undefined);
  const first = useStoreSelector(hostQuestions, firstOf);
  useEffect(
    () =>
      subscribeHostAsks((ask) => {
        if (ask.kind === 'withdrawn') {
          dropQuestion(ask.id);
        } else if (ask.kind === 'copy') {
          void copyText(ask.text).then((result) =>
            // i18n-ignore: an error's own text, shown inside the caller's translated sentence as every channel failure's is.
            answerHostAsk(ask.id, result === 'copied' ? { kind: 'copied' } : { kind: 'failed', message: 'The browser did not allow the copy.' }),
          );
        } else if (ask.kind === 'open') {
          answerHostAsk(ask.id, openBeside(ask.url));
        } else {
          askPerson({ ...ask, answer: (answer: HostAnswer) => answerHostAsk(ask.id, answer) });
        }
      }),
    [],
  );
  const waiting = first !== undefined && Dialog === undefined;
  useEffect(() => {
    if (!waiting) {
      return;
    }
    importWithMessages(() => import('./HostAskDialog')).then(
      (module) => setDialog(() => module.HostAskDialog),
      (error: unknown) => {
        // Closed, as the person would: whoever asked goes on, and the next question tries again.
        first?.answer({ kind: 'dismissed' });
        dropQuestion(first?.id ?? '');
        reportErrorToast(failureText(error));
      },
    );
  }, [waiting, first]);
  return Dialog === undefined || first === undefined ? undefined : <Dialog key={first.id} question={first} />;
}
