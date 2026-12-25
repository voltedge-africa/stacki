// One question of the server's on screen: the folder browser for a picker, a dialog for a notice or a copy. The answer goes
// back once, and the question leaves with it.
import { useRef } from 'react';
import type { HostAnswer } from '../../../shared/ipc/hostAsks';
import { CopyDialog } from './CopyDialog';
import { FolderBrowser } from './FolderBrowser';
import { dropQuestion, type OpenQuestion } from '../../ui/hostQuestions';
import { NoticeDialog } from './NoticeDialog';

export function HostAskDialog({ question }: { readonly question: OpenQuestion }) {
  const answered = useRef(false);
  const answer = (given: HostAnswer): void => {
    if (!answered.current) {
      answered.current = true;
      question.answer(given);
    }
    dropQuestion(question.id);
  };
  switch (question.kind) {
    case 'pick':
      return <FolderBrowser question={question} answer={answer} />;
    case 'notice':
      return <NoticeDialog question={question} answer={answer} />;
    case 'copy':
      return <CopyDialog question={question} answer={answer} />;
    default: {
      const exhaustive: never = question;
      return exhaustive;
    }
  }
}
