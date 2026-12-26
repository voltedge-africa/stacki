// The component mountInBrowser's smoke suite mounts (test/electron/http/webstudioLaunch.test.ts): it asks the replayed
// `window.avb` for an answer and shows what arrived, including whether a property holding `undefined` survived.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

interface Bridge {
  readonly readNote: (input: { readonly id: number }) => Promise<{ readonly text: string; readonly missing?: undefined }>;
}

function bridge(): Bridge {
  const value: unknown = Reflect.get(window, 'avb');
  if (typeof value !== 'object' || value === null) {
    throw new Error('mountedEntry: the page has a window.avb');
  }
  return {
    readNote: async (input) => {
      const answer: unknown = await Reflect.apply(Reflect.get(value, 'readNote'), value, [input]);
      const text: unknown = typeof answer === 'object' && answer !== null ? Reflect.get(answer, 'text') : undefined;
      if (typeof text !== 'string' || !Object.hasOwn(answer ?? {}, 'missing')) {
        throw new Error('mountedEntry: the answer kept its text and its undefined property');
      }
      return { text, missing: undefined };
    },
  };
}

function Note() {
  const [text, setText] = useState('loading');
  useEffect(() => {
    void bridge()
      .readNote({ id: location.hash === '#second' ? 2 : 1 })
      .then((note) => setText(note.text));
  }, []);
  return <p className="mounted-note">{text}</p>;
}

const root = document.getElementById('root');
if (root === null) {
  throw new Error('mountedEntry: the page has #root');
}
createRoot(root).render(<Note />);
