// Bold, italic and underline by their keys in rich text being typed in. Chromium and WebKit do this themselves in any
// editable element, and the editors have always left it to them; Firefox does not, and takes ⌘/Ctrl+B for its own
// bookmarks. So in a browser the keys are answered here, with the command those browsers run, whichever browser it is.
//
// Used by the page and by the canvas's frame script. The caller names its rich editors: a field of words or of chips is
// editable too, and takes no marks.
/// <reference lib="dom" />

const COMMANDS: Readonly<Record<string, string>> = { b: 'bold', i: 'italic', u: 'underline' };

export interface MarkKeyOptions {
  /** The person's keyboard: ⌘ on a Mac, Ctrl elsewhere. */
  readonly primary: 'meta' | 'control';
  /** The elements whose content takes marks. */
  readonly editors: string;
}

/** Answers the keys on `page` for as long as it lives. Called before any editor listens there: the canvas's keeps its keys to itself. */
export function answerMarkKeys(page: Window, { primary, editors }: MarkKeyOptions): void {
  page.addEventListener(
    'keydown',
    (event) => {
      const held = primary === 'meta' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const command = held && !event.altKey && !event.shiftKey ? COMMANDS[event.key.toLowerCase()] : undefined;
      const editor = event.target instanceof Element ? (event.target.closest(editors) ?? undefined) : undefined;
      if (command === undefined || editor === undefined || !(event.target instanceof HTMLElement) || !event.target.isContentEditable) {
        return;
      }
      // Not left to the browser either, which may have a use of its own for the key.
      event.preventDefault();
      page.document.execCommand(command);
    },
    true,
  );
}
