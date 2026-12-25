// What every call to the shell returns: a value, or why there is none (AGENTS.md rule 6). The bridge copies this small
// type instead of importing `shared/core/result.ts` because it must run with nothing else of the repository beside it.

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export type ShellFailure =
  /** No native window is attached: the page is in a browser tab, or the window has gone. */
  | { readonly kind: 'detached' }
  /** Neutralino answered, and the answer was no. */
  | { readonly kind: 'refused'; readonly code: string; readonly message: string }
  /** This shell has no such method: the released Neutralino, or another system's window. */
  | { readonly kind: 'unsupported' }
  /** Neutralino did not answer in time. */
  | { readonly kind: 'timeout'; readonly method: string }
  /** The argument cannot be used, or the reply was not the shape it should be. */
  | { readonly kind: 'invalid'; readonly message: string }
  /** A program of the operating system that had to be started did not do its work. */
  | { readonly kind: 'program'; readonly message: string };

export type ShellResult<T> = Result<T, ShellFailure>;

export function success<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

export function failure<E>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}

export function isRecord(input: unknown): input is Readonly<Record<string, unknown>> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

/** The value a JSON text holds, or undefined when it is not JSON. */
export function parseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}
