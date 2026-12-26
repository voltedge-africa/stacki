// The page in the desktop shell's window, driven by script: WebKit's own remote inspector, which WebKitGTK serves
// over HTTP when it is started with `WEBKIT_INSPECTOR_HTTP_SERVER` and the page allows inspection (the launcher's
// `WEBSTUDIO_INSPECT_PORT`, desktop/launcher/shellBundle.mts). No browser automation library is involved.
//
// The protocol is the inspector's JSON messages over one WebSocket. A page is a target, and what is said to it is
// wrapped: `Target.sendMessageToTarget` carries the message as text, and the answer comes back in a
// `Target.dispatchMessageFromTarget` event. Only four commands are used: `Runtime.evaluate`, `Runtime.awaitPromise`,
// `Page.enable` and `Page.setBootstrapScript`.
//
// The canvas is another origin, and this WebKit gives a frame no evaluation context of its own over the inspector
// (checked in 2.52: a frame target answers with the page's). So a small actor is put in every document as it is
// made (the bootstrap script); inside a frame it does what the page asks of it by message, the same way
// test/electron/http/browserEditor.test.ts drives the canvas in Chromium.

const ANSWER_MS_MAX = 30_000;
const CONNECT_POLL_MS = 25;

export interface InspectedPage {
  /** Evaluates an expression in the page and returns its value, which must be one JSON can carry. Throws when the expression throws. */
  readonly evaluate: (expression: string) => Promise<unknown>;
  /** The same for an expression that answers a promise: this WebKit's `Runtime.evaluate` does not wait for one. */
  readonly evaluateAwaited: (expression: string) => Promise<unknown>;
  /** Runs `source` in every document made from now on, before its own scripts, and in the page as it is now. */
  readonly runInEveryDocument: (source: string) => Promise<void>;
  readonly close: () => void;
}

interface TargetReply {
  readonly result: unknown;
  readonly error: unknown;
}

function field(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
}

function parseMessage(data: unknown): unknown {
  if (typeof data !== 'string') {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(data);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Connects to the page served at `port`, waiting up to `waitMsMax` for the shell to serve its inspector and list its
 * page. Rejects when that does not happen: the window did not start, or it was not started inspectable.
 */
export async function inspectPage(port: number, waitMsMax: number): Promise<InspectedPage> {
  const deadlineMs = performance.now() + waitMsMax;
  let lastFailure = 'the inspector did not answer';
  // Ends at the deadline, or sooner with a page.
  while (performance.now() < deadlineMs) {
    try {
      return await connect(port, Math.max(1, deadlineMs - performance.now()));
    } catch (error: unknown) {
      lastFailure = error instanceof Error ? error.message : String(error);
      await new Promise((resolve) => setTimeout(resolve, CONNECT_POLL_MS));
    }
  }
  throw new Error(`The page's inspector on port ${String(port)} could not be reached: ${lastFailure}`);
}

function connect(port: number, waitMsMax: number): Promise<InspectedPage> {
  return new Promise((resolve, reject) => {
    // The address WebKit's own target list links to: connection 1, target 1, a web page.
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/socket/1/1/WebPage`);
    const waiting = new Map<number, (reply: TargetReply) => void>();
    let pageTarget: string | undefined = undefined;
    let nextId = 0;
    let settled = false;
    const giveUp = setTimeout(() => fail(new Error('the inspector listed no page')), waitMsMax);

    const fail = (error: Error): void => {
      clearTimeout(giveUp);
      if (!settled) {
        settled = true;
        reject(error);
      }
      socket.close();
    };

    const send = (method: string, params: Readonly<Record<string, unknown>>): Promise<TargetReply> =>
      new Promise((answer, refuse) => {
        if (pageTarget === undefined || socket.readyState !== WebSocket.OPEN) {
          refuse(new Error('the page is not connected'));
          return;
        }
        nextId += 1;
        const id = nextId;
        const late = setTimeout(() => {
          waiting.delete(id);
          refuse(new Error(`the page did not answer ${method} within ${String(ANSWER_MS_MAX / 1000)} seconds`));
        }, ANSWER_MS_MAX);
        waiting.set(id, (reply) => {
          clearTimeout(late);
          answer(reply);
        });
        socket.send(
          JSON.stringify({ id, method: 'Target.sendMessageToTarget', params: { targetId: pageTarget, message: JSON.stringify({ id, method, params }) } }),
        );
      });

    const evaluate = async (expression: string): Promise<unknown> => {
      const reply = await send('Runtime.evaluate', { expression, returnByValue: true });
      if (reply.error !== undefined) {
        throw new Error(`the page refused the expression: ${JSON.stringify(reply.error)}`);
      }
      const outcome = field(reply.result, 'result');
      if (field(reply.result, 'wasThrown') === true) {
        throw new Error(`the expression threw in the page: ${String(field(outcome, 'description'))}\n${expression.slice(0, 400)}`);
      }
      return field(outcome, 'value');
    };

    const evaluateAwaited = async (expression: string): Promise<unknown> => {
      const reply = await send('Runtime.evaluate', { expression: `Promise.resolve(${expression})` });
      const promiseObjectId = field(field(reply.result, 'result'), 'objectId');
      if (field(reply.result, 'wasThrown') === true || typeof promiseObjectId !== 'string') {
        throw new Error(`the expression threw in the page: ${String(field(field(reply.result, 'result'), 'description'))}\n${expression.slice(0, 400)}`);
      }
      const settled = await send('Runtime.awaitPromise', { promiseObjectId, returnByValue: true });
      if (settled.error !== undefined || field(settled.result, 'wasThrown') === true) {
        const why = settled.error ?? field(field(settled.result, 'result'), 'description');
        throw new Error(`the promise was rejected in the page: ${JSON.stringify(why)}\n${expression.slice(0, 400)}`);
      }
      return field(field(settled.result, 'result'), 'value');
    };

    socket.addEventListener('error', () => fail(new Error('the inspector refused the connection')));
    socket.addEventListener('close', () => fail(new Error('the inspector closed the connection')));
    socket.addEventListener('message', (event) => {
      const message = parseMessage(event.data);
      const method = field(message, 'method');
      if (method === 'Target.targetCreated') {
        const target = field(field(message, 'params'), 'targetInfo');
        const targetId = field(target, 'targetId');
        if (pageTarget === undefined && field(target, 'type') === 'page' && typeof targetId === 'string') {
          pageTarget = targetId;
          clearTimeout(giveUp);
          settled = true;
          resolve({
            evaluate,
            evaluateAwaited,
            runInEveryDocument: async (source) => {
              await send('Page.enable', {});
              await send('Page.setBootstrapScript', { source });
              await evaluate(`${source}\ntrue`);
            },
            close: () => socket.close(),
          });
        }
      } else if (method === 'Target.dispatchMessageFromTarget') {
        const inner = parseMessage(field(field(message, 'params'), 'message'));
        const id = field(inner, 'id');
        if (typeof id === 'number') {
          const answer = waiting.get(id);
          waiting.delete(id);
          answer?.({ result: field(inner, 'result'), error: field(inner, 'error') });
        }
      }
    });
  });
}

/**
 * The actor for every document. In the page it gathers what frames answer; in a frame it clicks the element a
 * message names, as a person's pointer would (the canvas listens for pointer and mouse events, not `click` alone).
 */
export const FRAME_ACTOR = `(() => {
  if (window.parent === window) {
    if (window.reportAnswers === undefined) {
      window.reportAnswers = [];
      window.addEventListener('message', (event) => {
        if (event.data !== null && typeof event.data === 'object' && event.data.reportAnswer !== undefined) {
          window.reportAnswers.push(event.data.reportAnswer);
        }
      });
    }
    return;
  }
  window.addEventListener('message', (event) => {
    const ask = event.data !== null && typeof event.data === 'object' ? event.data.reportAsk : undefined;
    if (ask === undefined) {
      return;
    }
    const element = document.querySelector(ask.selector);
    if (element !== null && ask.kind === 'click') {
      const box = element.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, composed: true, button: 0, view: window };
      element.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1, isPrimary: true, buttons: 1 }));
      element.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
      element.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mouseup', at));
      element.dispatchEvent(new MouseEvent('click', at));
    }
    window.parent.postMessage({ reportAnswer: { id: ask.id, found: element !== null } }, '*');
  });
})();`;
