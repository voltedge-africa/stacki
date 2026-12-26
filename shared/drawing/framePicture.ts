// A frame's picture of itself, asked for by the page that holds it. The page cannot read another origin's document, so
// the script the preview proxy puts in every framed page (electron/preload/frameScript.ts) draws it and hands the
// picture over. The answer comes on a port of its own, so two questions never mix; a frame without the script never
// answers, and the page stops waiting.
//
// What a frame says is untrusted: the site's own scripts could answer. It can only lie about itself.

const DRAW_MESSAGE = 'webstudio:draw';
/** A frame that has the script says it has begun at once; one that has said nothing by now has none. */
const BEGIN_MS = 1_500;
/** A large page with many pictures on a slow computer. */
const DRAWN_MS = 30_000;

export interface FrameDrawRequest {
  readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly scale: number;
}

/** Asks `frame` for its picture: a PNG as a `data:` address, or undefined when it has none to give. */
export function askFrameForPicture(frame: Window, request: FrameDrawRequest): Promise<string | undefined> {
  const channel = new MessageChannel();
  return new Promise((resolve) => {
    let timer = setTimeout(() => finish(undefined), BEGIN_MS);
    const finish = (picture: string | undefined): void => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(picture);
    };
    channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === 'begun') {
        clearTimeout(timer);
        timer = setTimeout(() => finish(undefined), DRAWN_MS);
      } else {
        finish(typeof data === 'string' && data.startsWith('data:image/png;base64,') ? data : undefined);
      }
    };
    frame.postMessage({ type: DRAW_MESSAGE, ...request }, '*', [channel.port2]);
  });
}

/** Answers `askFrameForPicture` from inside the frame, with `draw`. */
export function answerPictureRequests(draw: (request: FrameDrawRequest) => Promise<string | undefined>): void {
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const [port] = event.ports;
    const request = event.source === window.parent ? parseRequest(event.data) : undefined;
    if (request === undefined || port === undefined) {
      return;
    }
    port.postMessage('begun');
    draw(request).then(
      (picture) => port.postMessage(picture),
      (error: unknown) => {
        console.warn('[webstudio] this page could not be drawn:', error);
        port.postMessage(undefined);
      },
    );
  });
}

function parseRequest(input: unknown): FrameDrawRequest | undefined {
  if (typeof input !== 'object' || input === null || Reflect.get(input, 'type') !== DRAW_MESSAGE) {
    return undefined;
  }
  const region: unknown = Reflect.get(input, 'region');
  const scale: unknown = Reflect.get(input, 'scale');
  if (typeof region !== 'object' || region === null || typeof scale !== 'number' || !(scale > 0 && scale <= 8)) {
    return undefined;
  }
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((side): unknown => Reflect.get(region, side));
  return finite(x) && finite(y) && finite(width) && finite(height) && width >= 1 && height >= 1 ? { region: { x, y, width, height }, scale } : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
