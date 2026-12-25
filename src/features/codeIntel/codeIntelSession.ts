// One editor's questions to code intelligence (shared/ipc/codeIntel.ts): each carries the editor's text as it is now,
// and each answer is parsed before the editor sees it. Until a first answer has come back the editor's own grammar
// suggestions do not wait for one, so a project whose types are still being read feels like an editor, not a spinner.
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import {
  CODE_INTEL_LIMITS,
  parseCodeIntelReply,
  UNAVAILABLE,
  type CodeIntelQuery,
  type CodeIntelReply,
  type EditorPresence,
} from '../../../shared/ipc/codeIntel';

/** The file an editor shows, asked for each time: a renamed file keeps its editor. */
export interface CodeIntelFile {
  readonly projectPath: string;
  /** Project-relative, `/`-separated. */
  readonly path: string;
}

export interface CodeIntelSession {
  readonly ask: (text: string, query: CodeIntelQuery) => Promise<CodeIntelReply>;
  /** Whether an answer has come back for this editor. */
  readonly ready: () => boolean;
  /** An editor nobody can see asks nothing: its questions would keep the process for no one. */
  readonly setVisibility: (visibility: 'visible' | 'hidden') => void;
  /** Says whether any editor is visible, so the process can be stopped when the last one goes. */
  readonly tell: (editors: EditorPresence) => void;
}

/** Extensions whose files have something to ask about. */
const ANSWERED = /\.(astro|ts|tsx|mts|cts|js|jsx|mjs|cjs|css|scss|sass|less|pcss|postcss|mdx|html)$/i;

export function codeIntelAnswers(path: string): boolean {
  return ANSWERED.test(path);
}

export function codeIntelSession(file: () => CodeIntelFile | undefined): CodeIntelSession {
  let ready = false;
  let hidden = false;
  // The last file shown: an editor that has closed may no longer name one, and the host still needs its project.
  let known = file();
  const current = (): CodeIntelFile | undefined => {
    known = file() ?? known;
    return file();
  };
  const send = async (shown: CodeIntelFile, text: string, query: CodeIntelQuery): Promise<CodeIntelReply> => {
    // A host without the channel (a test's stand-in) or a document past the bound keeps the plain editor.
    if (!codeIntelAnswers(shown.path) || text.length > CODE_INTEL_LIMITS.documentCharsMax || typeof window.avb?.codeIntel !== 'function') {
      return UNAVAILABLE;
    }
    try {
      const payload = parseIpcPayload('codeIntel:request', { projectPath: shown.projectPath, path: shown.path, text, query });
      return parseCodeIntelReply(await window.avb.codeIntel(payload));
    } catch (error: unknown) {
      // Suggestions are an extra: a failed question leaves the editor as it is, and says why where a developer looks.
      console.warn('[code intelligence]', error);
      return UNAVAILABLE;
    }
  };
  return {
    ready: () => ready,
    setVisibility: (visibility) => {
      current();
      hidden = visibility === 'hidden';
      // The process may be stopped while this editor is away, so it starts over as one that has had no answer.
      ready = ready && !hidden;
    },
    tell: (editors) => {
      current();
      if (known !== undefined) {
        void send(known, '', { kind: 'editors', editors });
      }
    },
    ask: async (text, query) => {
      const shown = current();
      if (shown === undefined || hidden) {
        return UNAVAILABLE;
      }
      const reply = await send(shown, text, query);
      ready = ready || (reply.kind !== 'unavailable' && !hidden);
      return reply;
    },
  };
}
