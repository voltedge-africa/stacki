// The four editing commands on the focused field (`native:undo`, `native:redo`, `native:copy`, `native:paste`), in a
// browser tab.
//
// In Electron's window the application menu takes ⌘Z, ⌘C and ⌘V before the page sees them, so when the key was
// meant for a text field the page asks main to run the command on the field (electron/core/appServices.ts). In a
// tab the key reaches the page first and the browser will run the command itself unless the page stops it. So
// while a menu key is being handled (`during`), a request for a native command only says "leave this key to the
// browser", and ./menuKeyBindings.ts lets the key through.
//
// A request outside a key press (the terminal's own paste shortcut) has no key to let through: undo, redo and copy
// are the document's own commands, and paste reads the clipboard's text, which the browser asks the person about.

const NATIVE_COMMANDS = ['undo', 'redo', 'copy', 'paste'] as const;
type NativeCommand = (typeof NATIVE_COMMANDS)[number];

export interface NativeEdits {
  /** The channels the page answers itself, for the transport (./socketTransport.ts `local`). */
  readonly local: Readonly<Record<string, (payload: unknown) => unknown>>;
  /** Runs `handle`, the page's handling of a key, and says whether it asked for the key's own native command. */
  readonly during: (handle: () => void) => 'native' | 'handled';
}

/** What the commands act on: the page's document and the person's clipboard. */
export interface EditTarget {
  readonly run: (command: 'undo' | 'redo' | 'copy') => void;
  readonly pasteText: () => Promise<void>;
}

export function createNativeEdits(target: EditTarget): NativeEdits {
  // Defined only while a key is being handled; then it holds whether a native command was asked for.
  let key: { asked: boolean } | undefined;
  const answer = (command: NativeCommand): { readonly ok: true } => {
    if (key !== undefined) {
      key.asked = true;
    } else if (command === 'paste') {
      void target.pasteText();
    } else {
      target.run(command);
    }
    return { ok: true };
  };
  return {
    local: Object.fromEntries(NATIVE_COMMANDS.map((command) => [`native:${command}`, () => answer(command)])),
    during: (handle) => {
      const held = { asked: false };
      key = held;
      try {
        handle();
      } finally {
        key = undefined;
      }
      return held.asked ? 'native' : 'handled';
    },
  };
}

/** The browser's document as the commands' target. */
export function documentEditTarget(page: Document, clipboard: Pick<Clipboard, 'readText'>): EditTarget {
  return {
    // `execCommand` is the only way a page reaches a field's own undo stack and the selection's copy; browsers keep
    // it for exactly this.
    run: (command) => void page.execCommand(command),
    pasteText: async () => {
      const text = await clipboard.readText();
      const field = page.activeElement;
      if (field === null || text === '') {
        return;
      }
      // First as a paste the field's own listeners can take (the terminal reads it this way); a plain text field
      // listens for nothing, so the text is typed into it instead, which keeps the field's undo.
      const transfer = new DataTransfer();
      transfer.setData('text/plain', text);
      const untaken = field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
      if (untaken) {
        page.execCommand('insertText', false, text);
      }
    },
  };
}
