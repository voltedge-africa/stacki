// One question of the server's on screen: the folder browser for a picker, a dialog for a notice. The answer goes
// back once, and the question leaves with it.
import { useRef } from 'react';
import type { HostAnswer } from '../../../shared/ipc/hostAsks';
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
  return question.kind === 'pick' ? <FolderBrowser question={question} answer={answer} /> : <NoticeDialog question={question} answer={answer} />;
}
