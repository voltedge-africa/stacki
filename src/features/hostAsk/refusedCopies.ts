// Copies a browser refuses. WebKit writes to the clipboard only in answer to a press, and forgets the press while a
// copy waits for the server: a link that is made first, a path the server knows, an app's own copy button. Electron
// asks for no press. So where the browser refuses, the desktop shell copies through the system, and in a tab the
// person is shown a Copy button: that press is one the browser takes.
//
// It stands in for `navigator.clipboard.writeText` itself, so every copy in the editor has it.
import { boolean, record } from '../../../shared/core/boundary';
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import { clientKind } from '../../lib/clientPlatform';
import { askPerson } from '../../ui/hostQuestions';

/** The ways left once the browser has refused, in the order they are tried. Each says whether the text was copied. */
export interface CopyRoutes {
  readonly inShell: (text: string) => Promise<boolean>;
  /** Asks the person for a press, which calls `copy`. */
  readonly onPress: (text: string, copy: () => Promise<boolean>) => Promise<boolean>;
}

/** Puts the stand-in on `clipboard`; the returned function takes it off again. */
export function catchRefusedCopies(clipboard: Pick<Clipboard, 'writeText'>, routes: CopyRoutes = ROUTES): () => void {
  const write = clipboard.writeText.bind(clipboard);
  const copyNow = async (text: string): Promise<boolean> => {
    try {
      await write(text);
      return true;
    } catch (error: unknown) {
      console.warn('[copy] the browser refused a copy on a press:', error);
      return false;
    }
  };
  const writeText = async (text: string): Promise<void> => {
    try {
      await write(text);
    } catch (refusal: unknown) {
      if (!(await routes.inShell(text)) && !(await routes.onPress(text, () => copyNow(text)))) {
        throw refusal;
      }
    }
  };
  Object.defineProperty(clipboard, 'writeText', { configurable: true, writable: true, value: writeText });
  return () => {
    Reflect.deleteProperty(clipboard, 'writeText');
  };
}

const ROUTES: CopyRoutes = {
  inShell: async (text) => {
    if (clientKind() !== 'shell') {
      return false;
    }
    return boolean(record(await window.avb.copyOnHost(parseIpcPayload('host:copy', { text })))['done']);
  },
  onPress: (text, copy) =>
    new Promise((resolve) => {
      askPerson({ kind: 'copy', id: crypto.randomUUID(), text, copy, answer: (answer) => resolve(answer.kind === 'copied') });
    }),
};
