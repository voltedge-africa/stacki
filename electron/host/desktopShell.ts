// The desktop window as the server's host uses it: the part of `desktop/bridge`'s ShellBridge the services need, said
// here in this program's own types so the server never imports the shell's files (desktop/README.md). A ShellBridge
// fits it as it is.
//
// The window attaches after the server has started and may leave before it, so whether there is one is asked at each
// use (`isAttached`), and a call that finds none answers a failure rather than waiting.

type ShellAnswer<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly error: { readonly kind: string } };

interface ShellFileFilter {
  readonly name: string;
  readonly extensions: readonly string[];
}

export interface DesktopShell {
  readonly isAttached: () => boolean;
  /** The chosen folder; undefined when the person canceled. */
  readonly pickFolder: (options: { readonly title: string; readonly startAt?: string }) => Promise<ShellAnswer<string | undefined>>;
  /** The chosen files; none when the person canceled. */
  readonly pickFiles: (options: {
    readonly title: string;
    readonly startAt?: string;
    readonly filters?: readonly ShellFileFilter[];
    readonly choose: 'one' | 'many';
  }) => Promise<ShellAnswer<readonly string[]>>;
  readonly showInFileManager: (file: string) => Promise<ShellAnswer<undefined>>;
  readonly openExternal: (url: string) => Promise<ShellAnswer<undefined>>;
  readonly writeClipboardText: (text: string) => Promise<ShellAnswer<undefined>>;
  /** A new process for the page, loading `url`; a shell that cannot answers the failure `unsupported`. */
  readonly freshPage: (url: string) => Promise<ShellAnswer<undefined>>;
  readonly window: {
    readonly minimize: () => Promise<ShellAnswer<undefined>>;
    readonly maximize: () => Promise<ShellAnswer<undefined>>;
    readonly unmaximize: () => Promise<ShellAnswer<undefined>>;
    readonly isMaximized: () => Promise<ShellAnswer<boolean>>;
    readonly setFullScreen: (state: 'on' | 'off') => Promise<ShellAnswer<undefined>>;
    readonly isFullScreen: () => Promise<ShellAnswer<boolean>>;
    readonly focus: () => Promise<ShellAnswer<undefined>>;
    /** Asks to close as the person's own click on the close button does. */
    readonly close: () => ShellAnswer<undefined>;
  };
}
