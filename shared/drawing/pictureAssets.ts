// The files a picture of a document needs with it. An SVG drawn as an image may load nothing, so every font and
// picture the document shows is put in the SVG itself as a `data:` address.
//
// A file of the document's own origin is read as the document read it. Another origin's may refuse: then the host's own
// way is tried (the preview proxy fetches a public picture for the canvas, electron/http/previewProxy.ts), and what
// cannot be read at all is left out of the picture.

/** Another way to a file the document may not read itself; undefined when there is none, or it failed. */
export type FileReader = (address: string) => Promise<Blob | undefined>;

export interface PictureAssets {
  /** `address` as a `data:` address, or undefined when it cannot be read. Each file is read once for the page's life. */
  readonly dataOf: (address: string) => Promise<string | undefined>;
  readonly textOf: (address: string) => Promise<string | undefined>;
}

/** Files read at once: the browser queues more than six to one server anyway. */
const TOGETHER = 6;

export function createPictureAssets(readElsewhere: FileReader): PictureAssets {
  // By address, for as long as the document lives: a recording draws the same page many times a second. Ends with the
  // files the document shows.
  const files = new Map<string, Promise<Blob | undefined>>();
  const data = new Map<string, Promise<string | undefined>>();
  const read = (address: string): Promise<Blob | undefined> => {
    const held = files.get(address);
    if (held !== undefined) {
      return held;
    }
    const reading = readHere(address).then((blob) => blob ?? readElsewhere(address).catch(() => undefined));
    files.set(address, reading);
    return reading;
  };
  return {
    dataOf: (address) => {
      if (address.startsWith('data:')) {
        return Promise.resolve(address);
      }
      const held = data.get(address);
      if (held !== undefined) {
        return held;
      }
      const reading = read(address).then((blob) => (blob === undefined ? undefined : dataAddress(blob)));
      data.set(address, reading);
      return reading;
    },
    textOf: (address) => read(address).then((blob) => blob?.text()),
  };
}

async function readHere(address: string): Promise<Blob | undefined> {
  try {
    const answer = await fetch(address, { cache: 'force-cache', credentials: 'same-origin' });
    return answer.ok ? await answer.blob() : undefined;
  } catch {
    // Another origin that shares nothing, or a file that is gone.
    return undefined;
  }
}

export function dataAddress(blob: Blob): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new globalThis.FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(blob);
  });
}

/** Runs `work` for every item, a few at a time. */
export async function eachOf<Item>(items: readonly Item[], work: (item: Item) => Promise<void>): Promise<void> {
  for (let index = 0; index < items.length; index += TOGETHER) {
    await Promise.all(items.slice(index, index + TOGETHER).map(work));
  }
}
