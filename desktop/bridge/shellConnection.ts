// One authenticated WebSocket to Neutralino.
//
// How the token is had: Neutralino makes a random access token at start and gives it to the first request for
// `/__neutralino_globals.js`, once (`tokenSecurity: "one-time"`). This client is that request. Asking first also shuts
// the door: any later request, from another program or a page in the person's browser, gets an empty token. If the token
// is already gone when we ask, somebody else holds it, so the connection fails and the caller closes the window.
//
// Why calls wait in line: Neutralino runs one native call at a time, on the thread that reads the socket. While a file
// dialog is open it answers nothing else. Sending one call at a time keeps a call's time limit honest: the clock starts
// when Neutralino can start on it, not while a person is still choosing a folder.
//
// Why there is a gap between calls: on Linux that thread calls GTK directly while the main thread is handling the
// events of the call before, and GTK is not made for two threads. Calls sent back to back crashed the window within a few
// seconds (`gdk_display_get_event`, an assertion; also a segmentation fault). With 5 ms between them, 2,000 calls of each
// kind on a moving page crashed nothing. The gap is ten times that. It is also why this bridge makes no call it can do
// without: a window's first bounds are in its configuration, and its last ones are read once, when it closes.
//
// Why the first call waits: the same fault is likeliest while the window is being put on the screen. A call made in that
// moment crashed it, or was forgotten by the window manager. 300 ms later neither happened again.

import { OPERATING_SYSTEM } from './operatingSystem.ts';
import { failure, success, type ShellResult } from './shellResult.ts';
import { parseAccessToken, parseShellMessage, type ShellEvent } from './shellMessages.ts';

/** The name this server has among Neutralino's extensions; `neutralino.config.json` lists it, or the socket is refused. */
const SHELL_EXTENSION_ID = 'webstudioServer';

const CONNECTION_LIMITS = {
  /** Neutralino listens about 40 ms after it starts; a loaded machine takes longer. */
  connectMsMax: 10_000,
  retryDelayMs: 20,
  callMsMax: 5_000,
  callGapMs: 50,
  /** How long the window is left alone after it appeared, and how long its appearance is waited for (Linux). */
  settleMs: 400,
  appearMsMax: 1_500,
} as const;

/** `person`: the call ends when somebody answers a dialog, however long that takes. */
type CallWait = 'machine' | 'person';

export interface ConnectOptions {
  /** False once the shell's process has ended, so a window that failed to start is not waited for. */
  readonly isShellRunning: () => boolean;
  readonly onEvent: (event: ShellEvent) => void;
}

export interface ShellConnection {
  readonly call: (method: string, data: Readonly<Record<string, unknown>>, wait?: CallWait) => Promise<ShellResult<unknown>>;
  /** Sends without waiting in line or for an answer. */
  readonly post: (method: string, data: Readonly<Record<string, unknown>>) => void;
  /** Settles when the socket has closed, which is when the shell has gone. */
  readonly closed: Promise<void>;
  readonly close: () => void;
}

const DETACHED = { kind: 'detached' } as const;

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

export async function connectToShell(port: number, options: ConnectOptions): Promise<ShellResult<ShellConnection>> {
  const token = await readAccessToken(port, options.isShellRunning);
  if (!token.ok) {
    return token;
  }
  const connectToken = token.value.slice(token.value.indexOf('.') + 1);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?extensionId=${SHELL_EXTENSION_ID}&connectToken=${connectToken}`);
  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener('open', () => resolve(true), { once: true });
    socket.addEventListener('close', () => resolve(false), { once: true });
    // An error is always followed by `close`; without a listener it would be reported as uncaught.
    socket.addEventListener('error', () => resolve(false));
  });
  return opened
    ? success(openConnection(socket, token.value, options.onEvent))
    : failure({ kind: 'refused', code: 'socket', message: 'Neutralino refused the socket' });
}

async function readAccessToken(port: number, isShellRunning: () => boolean): Promise<ShellResult<string>> {
  const deadlineMs = performance.now() + CONNECTION_LIMITS.connectMsMax;
  while (performance.now() < deadlineMs) {
    if (!isShellRunning()) {
      return failure(DETACHED);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/__neutralino_globals.js`, { signal: AbortSignal.timeout(CONNECTION_LIMITS.callMsMax) });
      const token = parseAccessToken(await response.text());
      return token === undefined ? failure({ kind: 'refused', code: 'token', message: 'another program took the access token first' }) : success(token);
    } catch {
      // Not listening yet. Any other fault repeats until the deadline and is then reported as a timeout.
      await pause(CONNECTION_LIMITS.retryDelayMs);
    }
  }
  return failure({ kind: 'timeout', method: 'connect' });
}

function openConnection(socket: WebSocket, accessToken: string, onEvent: (event: ShellEvent) => void): ShellConnection {
  const waiting = new Map<string, (result: ShellResult<unknown>) => void>();
  let callCount = 0;
  let appeared: () => void = () => undefined;
  const settled = async (): Promise<void> => {
    // A window that appears gets the focus or is refused it, and either is an event.
    await Promise.race([new Promise<void>((resolve) => (appeared = resolve)), pause(CONNECTION_LIMITS.appearMsMax)]);
    await pause(CONNECTION_LIMITS.settleMs);
  };
  let line: Promise<unknown> = OPERATING_SYSTEM === 'linux' ? settled() : Promise.resolve();

  const closed = new Promise<void>((resolve) => {
    socket.addEventListener('close', () => {
      for (const settle of waiting.values()) {
        settle(failure(DETACHED));
      }
      waiting.clear();
      onEvent({ kind: 'gone' });
      resolve();
    });
  });
  socket.addEventListener('message', (message) => {
    const parsed = parseShellMessage(String(message.data));
    if (parsed.kind === 'event') {
      if (parsed.event.kind === 'focus' || parsed.event.kind === 'blur') {
        appeared();
      }
      onEvent(parsed.event);
    } else if (parsed.kind === 'reply') {
      // An answer that comes after its time limit finds nobody waiting.
      waiting.get(parsed.id)?.(parsed.result);
    }
  });

  const send = (method: string, data: Readonly<Record<string, unknown>>): string => {
    callCount += 1;
    const id = String(callCount);
    socket.send(JSON.stringify({ id, method, accessToken, data }));
    return id;
  };

  const callNow = (method: string, data: Readonly<Record<string, unknown>>, wait: CallWait): Promise<ShellResult<unknown>> => {
    if (socket.readyState !== WebSocket.OPEN) {
      return Promise.resolve(failure(DETACHED));
    }
    return new Promise((resolve) => {
      const id = send(method, data);
      const timer = wait === 'person' ? undefined : setTimeout(() => settle(failure({ kind: 'timeout', method })), CONNECTION_LIMITS.callMsMax);
      const settle = (result: ShellResult<unknown>): void => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(result);
      };
      waiting.set(id, settle);
    });
  };

  return {
    call: (method, data, wait = 'machine') => {
      const result = line.then(() => callNow(method, data, wait));
      line = result.then(() => pause(CONNECTION_LIMITS.callGapMs));
      return result;
    },
    post: (method, data) => {
      if (socket.readyState === WebSocket.OPEN) {
        send(method, data);
      }
    },
    closed,
    close: () => socket.close(),
  };
}
