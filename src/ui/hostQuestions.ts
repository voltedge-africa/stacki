// The questions waiting for the person: the server's (a picker a service asked for, a notice), and the page's own
// (where to put a dropped folder). One is on screen at a time, in the order they came; src/features/hostAsk/ draws it.
// Here, below the features, because more than one of them asks.
import type { FolderFailure, HostAnswer, NoticeQuestion, PickQuestion } from '../../shared/ipc/hostAsks';
import type { MessageKey } from '../lib/i18n/localeContext';
import { createStore, type ReadonlyStore } from './createStore';

export type OpenQuestion = { readonly answer: (answer: HostAnswer) => void } & (
  | ({ readonly kind: 'pick' } & PickQuestion)
  | ({ readonly kind: 'notice' } & NoticeQuestion)
  /** A copy the browser wants a press for: `copy` is called by one, and says whether the text is on the clipboard now. */
  | { readonly kind: 'copy'; readonly id: string; readonly text: string; readonly copy: () => Promise<boolean> }
);

const questions = createStore<readonly OpenQuestion[]>([]);
export const hostQuestions: ReadonlyStore<readonly OpenQuestion[]> = questions;

export function askPerson(question: OpenQuestion): void {
  questions.update((waiting) => [...waiting, question]);
}

/** The question is over: answered, or taken back by the server. */
export function dropQuestion(id: string): void {
  questions.update((waiting) => waiting.filter((question) => question.id !== id));
}

/** Lets the person choose a folder or files on the server's computer, from the page itself; undefined when they closed it. */
export function pickOnServer(question: Omit<PickQuestion, 'id'>): Promise<readonly string[] | undefined> {
  return new Promise((resolve) => {
    askPerson({ kind: 'pick', id: crypto.randomUUID(), ...question, answer: (answer) => resolve(answer.kind === 'paths' ? answer.paths : undefined) });
  });
}

const FAILURES = {
  'not-absolute': 'host.folder.failure.missing',
  missing: 'host.folder.failure.missing',
  'not-a-folder': 'host.folder.failure.notFolder',
  'not-allowed': 'host.folder.failure.notAllowed',
  'bad-cursor': 'host.folder.failure.unreadable',
  unreadable: 'host.folder.failure.unreadable',
  exists: 'host.folder.failure.exists',
  'bad-name': 'host.folder.failure.badName',
  unavailable: 'host.folder.failure.unreadable',
} as const satisfies Record<FolderFailure, MessageKey>;

/** The words for why a folder could not be listed or made. */
export function folderFailureKey(reason: FolderFailure): (typeof FAILURES)[FolderFailure] {
  return FAILURES[reason];
}
