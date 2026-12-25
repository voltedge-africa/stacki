// A picture of what a document shows, drawn by a script inside it. No browser lets a page photograph itself
// (Electron's `capturePage` has no counterpart), so the document is copied into an SVG as a `foreignObject`, with its
// styles, fonts and pictures in it, and the browser draws that SVG onto a canvas. The canvas can be read back because
// everything in the SVG is the document's own data.
//
// It is a second drawing and not a photograph. What it cannot show:
//   - another origin's frames and the pixels of a protected video or canvas: an empty box in their place;
//   - a hover, a focus ring, a text selection and the caret;
//   - a sticky element's stuck position (it is drawn where it would stand unscrolled), and native form widgets are
//     drawn by the browser anew;
//   - a CSS animation is drawn at the moment of the picture; one of a pseudo-element, at its resting style.
//
// Nothing here changes the live document.
import { eachOf, type PictureAssets } from './pictureAssets';
import { pictureStyles } from './pictureStyles';

const SVG = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';

/** A part of the viewport, in CSS pixels. */
export interface PictureRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PictureOptions {
  readonly region: PictureRegion;
  /** Pixels of the picture for each CSS pixel. */
  readonly scale: number;
  readonly assets: PictureAssets;
  /** A frame's own picture of the part of it that is asked for, as a `data:` address; undefined leaves its box empty. */
  readonly frame: (frame: HTMLIFrameElement, region: PictureRegion) => Promise<string | undefined>;
}

/** Elements that draw nothing, or whose work (styles) is carried another way. */
const LEFT_OUT = new Set(['script', 'noscript', 'style', 'link', 'meta', 'base', 'template', 'title']);
/** Names an XML document can hold; a framework's `@click` and `:class` would break the whole picture. */
const XML_NAME = /^[A-Za-z_][\w.-]*$/;
/** What a stylesheet can show a picture through. */
const PICTURE_PROPERTIES = ['background-image', 'mask-image', '-webkit-mask-image', 'border-image-source', 'list-style-image', 'content'] as const;

export async function drawDocument(document: Document, options: PictureOptions): Promise<HTMLCanvasElement> {
  const view = document.defaultView;
  if (view === null) {
    throw new Error('The document is not shown anywhere.');
  }
  const { region, scale } = options;
  // In one go, before anything is waited for, so the copy is of one moment.
  const copy = copyDocument(document, view, region);
  await Promise.all([
    eachOf(copy.pictures, async ({ element, address }) => {
      const data = await options.assets.dataOf(address);
      element.setAttribute(element.localName === 'image' ? 'href' : 'src', data ?? EMPTY_PICTURE);
    }),
    eachOf(copy.frames, async ({ frame, element, shown }) => {
      const data = await options.frame(frame, shown);
      if (data !== undefined) {
        element.setAttribute('src', data);
      }
    }),
  ]);
  const styles = await pictureStyles(document, copy.shownPictures, options.assets);
  const width = view.innerWidth;
  const height = view.innerHeight;
  const image = new view.Image(width, height);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgOf(document, view, copy.root, styles))}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(region.width * scale));
  canvas.height = Math.max(1, Math.round(region.height * scale));
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new Error('This browser has no canvas to draw on.');
  }
  const draw = (): void => {
    context.setTransform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
    context.drawImage(image, 0, 0, width, height);
  };
  draw();
  if (isWebKit(view)) {
    // WebKit says the SVG is ready before the pictures inside it are; a moment later they are there.
    await new Promise((resolve) => setTimeout(resolve, 120));
    draw();
  }
  return canvas;
}

const EMPTY_PICTURE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function isWebKit(view: Window): boolean {
  return /AppleWebKit/.test(view.navigator.userAgent) && !/Chrom(?:e|ium)/.test(view.navigator.userAgent);
}

interface DocumentCopy {
  readonly root: HTMLElement;
  readonly pictures: readonly { readonly element: Element; readonly address: string }[];
  readonly frames: readonly { readonly frame: HTMLIFrameElement; readonly element: Element; readonly shown: PictureRegion }[];
  /** Addresses of the pictures its styles show. */
  readonly shownPictures: ReadonlySet<string>;
}

/** The live elements and their copies, side by side, and what is still to be fetched for them. */
class Copier {
  readonly pictures: { readonly element: Element; readonly address: string }[] = [];
  readonly frames: { readonly frame: HTMLIFrameElement; readonly element: Element; readonly shown: PictureRegion }[] = [];
  readonly shownPictures = new Set<string>();
  private readonly animated: ReadonlyMap<Element, readonly string[]>;

  constructor(
    private readonly document: Document,
    private readonly view: Window & typeof globalThis,
    private readonly region: PictureRegion,
  ) {
    this.animated = animatedProperties(document);
  }

  /** `top` and everything in it, or undefined for an element that draws nothing. */
  copy(top: Element): Element | undefined {
    const made = this.copyOne(top);
    if (made === undefined) {
      return undefined;
    }
    // One level after another. Bounded by the document: each element is copied once.
    for (let waiting = [{ live: top, made }]; waiting.length > 0;) {
      waiting = waiting.flatMap((parent) => this.copyInside(parent.live, parent.made));
    }
    return made;
  }

  private copyOne(live: Element): Element | undefined {
    if (LEFT_OUT.has(live.localName)) {
      return undefined;
    }
    const clone = live.cloneNode(false);
    const made = this.replacement(live) ?? (isElement(clone) ? clone : undefined);
    if (made !== undefined) {
      this.cleanAttributes(made);
      this.keepState(live, made);
      this.collectPictures(live);
    }
    return made;
  }

  /** Copies what is directly in `live` into `made`, and answers the pairs whose own insides are still to come. */
  private copyInside(live: Element, made: Element): { readonly live: Element; readonly made: Element }[] {
    if (made.localName !== live.localName) {
      return []; // A picture of the element stands for it and everything in it.
    }
    if (live.localName === 'textarea') {
      return []; // What it shows is its value, which is written already.
    }
    const { view } = this;
    const scrolled = live !== this.document.documentElement && live !== this.document.body && (live.scrollTop !== 0 || live.scrollLeft !== 0);
    const inside: { readonly live: Element; readonly made: Element }[] = [];
    for (const { node, scope } of this.shownIn(live)) {
      if (node.nodeType === 3) {
        made.append(this.document.createTextNode(xmlText(node.nodeValue ?? '')));
      }
      const copied = isElement(node) ? this.copyOne(node) : undefined;
      if (!isElement(node) || copied === undefined) {
        continue;
      }
      if (scope === 'shadow') {
        // A shadow tree's own styles stay behind with it, so each of its elements carries what they came to.
        inlineStyle(copied, view.getComputedStyle(node));
      }
      if (scrolled) {
        shift(copied, -live.scrollLeft, -live.scrollTop);
      }
      made.append(copied);
      inside.push({ live: node, made: copied });
    }
    return inside;
  }

  /** The nodes drawn inside `live`: its shadow tree where it has one, with what the page put in a slot where the slot is. */
  private shownIn(live: Element): readonly { readonly node: Node; readonly scope: 'page' | 'shadow' }[] {
    const root = live.getRootNode();
    const own = live.shadowRoot === null && !(root instanceof this.view.ShadowRoot) ? ('page' as const) : ('shadow' as const);
    const shown: { readonly node: Node; readonly scope: 'page' | 'shadow' }[] = [];
    for (const node of (live.shadowRoot ?? live).childNodes) {
      const given = node instanceof this.view.HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
      if (given.length > 0) {
        shown.push(...given.map((each) => ({ node: each, scope: 'page' as const })));
      } else {
        shown.push({ node, scope: own });
      }
    }
    return shown;
  }

  /** Elements whose pixels are not in their markup: drawn as a picture in the same box. */
  private replacement(live: Element): Element | undefined {
    const { view } = this;
    if (live instanceof view.HTMLCanvasElement) {
      return this.boxed(
        live,
        attempt(() => live.toDataURL()),
      );
    }
    if (live instanceof view.HTMLVideoElement) {
      const poster = live.poster === '' ? undefined : live.poster;
      const box = this.boxed(live, frameOf(live) ?? undefined);
      if (box.getAttribute('src') === EMPTY_PICTURE && poster !== undefined) {
        this.pictures.push({ element: box, address: poster });
      }
      return box;
    }
    if (live instanceof view.HTMLIFrameElement) {
      const box = this.boxed(live, undefined);
      const rect = live.getBoundingClientRect();
      const across = live.offsetWidth === 0 ? 1 : rect.width / live.offsetWidth;
      if (rect.width > 0 && rect.height > 0 && overlaps(rect, this.region)) {
        // The whole of the frame's own viewport: the box it is drawn in is that size, whatever the canvas is zoomed to.
        this.frames.push({
          frame: live,
          element: box,
          shown: { x: 0, y: 0, width: Math.round(rect.width / across), height: Math.round(rect.height / across) },
        });
      }
      return box;
    }
    return undefined;
  }

  private boxed(live: Element, picture: string | undefined): Element {
    const box = this.document.createElement('img');
    for (const { name, value } of live.attributes) {
      if (name !== 'src' && name !== 'srcset') {
        attempt(() => box.setAttribute(name, value));
      }
    }
    inlineStyle(box, this.view.getComputedStyle(live));
    box.setAttribute('src', picture ?? EMPTY_PICTURE);
    return box;
  }

  private cleanAttributes(made: Element): void {
    for (const { name } of [...made.attributes]) {
      if (!XML_NAME.test(name) || /^on/i.test(name)) {
        if (name !== 'xlink:href' && name !== 'xml:space') {
          made.removeAttribute(name);
        }
      }
    }
  }

  /** What the person sees of an element that its markup does not say. */
  private keepState(live: Element, made: Element): void {
    const { view } = this;
    if (live instanceof view.HTMLImageElement) {
      made.removeAttribute('srcset');
      made.removeAttribute('sizes');
      made.removeAttribute('loading');
      const address = live.currentSrc === '' ? live.src : live.currentSrc;
      made.setAttribute('src', EMPTY_PICTURE);
      if (address !== '') {
        this.pictures.push({ element: made, address });
      }
    } else if (live.localName === 'image' && live.hasAttribute('href')) {
      this.pictures.push({ element: made, address: new URL(live.getAttribute('href') ?? '', this.document.baseURI).href });
    } else if (live.localName === 'source') {
      made.removeAttribute('srcset');
    } else if (live instanceof view.HTMLInputElement) {
      if (live.type === 'checkbox' || live.type === 'radio') {
        made.toggleAttribute('checked', live.checked);
      } else if (live.type !== 'file') {
        made.setAttribute('value', live.type === 'password' ? '•'.repeat(live.value.length) : xmlText(live.value));
      }
    } else if (live instanceof view.HTMLTextAreaElement) {
      made.replaceChildren(xmlText(live.value));
    } else if (live instanceof view.HTMLOptionElement) {
      made.toggleAttribute('selected', live.selected);
    }
    // The top layer is the browser's, above every z-index; the copy has none, so its members are placed where they stand.
    if (matches(live, ':modal') || matches(live, ':popover-open')) {
      made.removeAttribute('popover');
      const rect = live.getBoundingClientRect();
      style(made)?.setProperty('display', view.getComputedStyle(live).display, 'important');
      for (const [property, value] of [
        ['position', 'fixed'],
        ['inset', `${String(rect.top)}px auto auto ${String(rect.left)}px`],
        ['margin', '0'],
        ['width', `${String(rect.width)}px`],
        ['height', `${String(rect.height)}px`],
        ['transform', 'none'],
        ['z-index', '2147483647'],
      ] as const) {
        style(made)?.setProperty(property, value, 'important');
      }
    }
    const moving = this.animated.get(live);
    if (moving !== undefined) {
      const now = view.getComputedStyle(live);
      for (const property of moving) {
        style(made)?.setProperty(property, now.getPropertyValue(property), 'important');
      }
    }
  }

  private collectPictures(live: Element): void {
    for (const pseudo of [undefined, '::before', '::after'] as const) {
      const shown = this.view.getComputedStyle(live, pseudo);
      if (pseudo !== undefined && shown.content === 'none') {
        continue;
      }
      for (const property of PICTURE_PROPERTIES) {
        const value = shown.getPropertyValue(property);
        if (value.includes('url(')) {
          for (const [, address] of value.matchAll(/url\("([^"]+)"\)/g)) {
            if (address !== undefined && !address.startsWith('data:') && !address.startsWith('#')) {
              this.shownPictures.add(address);
            }
          }
        }
      }
    }
  }
}

function copyDocument(document: Document, view: Window & typeof globalThis, region: PictureRegion): DocumentCopy {
  const copier = new Copier(document, view, region);
  const root = copier.copy(document.documentElement);
  if (!(root instanceof view.HTMLElement)) {
    throw new Error('The document has nothing to draw.');
  }
  return { root, pictures: copier.pictures, frames: copier.frames, shownPictures: copier.shownPictures };
}

/** The copy as an SVG the size of the viewport, so widths, `vh` and media queries come out as they are on screen. */
function svgOf(document: Document, view: Window & typeof globalThis, root: HTMLElement, styles: string): string {
  const live = document.documentElement;
  const rootStyle = view.getComputedStyle(live);
  const width = view.innerWidth;
  const height = view.innerHeight;
  const svg = document.createElementNS(SVG, 'svg');
  // `:root` is the SVG here, so it carries what `:root[data-theme="dark"]` and its like are told by.
  for (const { name, value } of root.attributes) {
    if (name !== 'style' && name !== 'id') {
      svg.setAttribute(name, value);
    }
  }
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute(
    'style',
    // The page's inline variables, then what keeps `:root`'s own box rules from bending the picture. `rem` is the SVG's font size.
    `${live.getAttribute('style') ?? ''};display:block;position:static;margin:0;padding:0;border:0;transform:none;opacity:1;background:none;width:${String(width)}px;height:${String(height)}px;min-width:0;min-height:0;max-width:none;max-height:none;overflow:hidden;font-size:${rootStyle.fontSize}`,
  );
  const sheet = document.createElementNS(SVG, 'style');
  // Last, over the page's own: nothing starts to move in a picture.
  sheet.textContent = xmlText(`${styles}\n*,*::before,*::after{animation:none!important;transition:none!important}`);
  const holder = document.createElementNS(SVG, 'foreignObject');
  holder.setAttribute('width', String(width));
  holder.setAttribute('height', String(height));
  const page = document.createElementNS(XHTML, 'div');
  page.setAttribute(
    'style',
    `all:initial;display:block;position:relative;width:${String(width)}px;height:${String(height)}px;overflow:hidden;background:${canvasColor(document, view)};color-scheme:${rootStyle.colorScheme}`,
  );
  // The root's own rules are written for `:root`, which this element is not any more, so it carries what they came to.
  inlineStyle(root, rootStyle);
  root.style.setProperty('position', 'relative');
  root.style.setProperty('inset', `${String(-view.scrollY)}px auto auto ${String(-view.scrollX)}px`);
  root.style.setProperty('overflow', 'visible');
  root.style.setProperty('background', 'none');
  page.append(root);
  holder.append(page);
  svg.append(sheet, holder);
  return new view.XMLSerializer().serializeToString(svg);
}

/** What the browser paints behind the page: the root's background, or the body's when the root has none, or white. */
function canvasColor(document: Document, view: Window): string {
  for (const element of [document.documentElement, document.body]) {
    const color = view.getComputedStyle(element).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') {
      return color;
    }
  }
  return view.getComputedStyle(document.documentElement).colorScheme.includes('dark') ? '#121212' : '#fff';
}

/** The properties each element's running or held animations set now. */
function animatedProperties(document: Document): ReadonlyMap<Element, readonly string[]> {
  const found = new Map<Element, string[]>();
  for (const animation of document.getAnimations()) {
    const effect = animation.effect;
    if (effect === null || !('getKeyframes' in effect) || !('target' in effect)) {
      continue;
    }
    const { target, pseudoElement } = effect as KeyframeEffect;
    if (target === null || (pseudoElement !== null && pseudoElement !== undefined)) {
      continue;
    }
    const properties = found.get(target) ?? [];
    for (const keyframe of (effect as KeyframeEffect).getKeyframes()) {
      for (const property of Object.keys(keyframe)) {
        if (!KEYFRAME_FIELDS.has(property)) {
          properties.push(property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));
        }
      }
    }
    found.set(target, properties);
  }
  return found;
}

const KEYFRAME_FIELDS = new Set(['offset', 'computedOffset', 'easing', 'composite']);

/** Writes everything `from` says onto `element`'s own style. */
function inlineStyle(element: Element, from: CSSStyleDeclaration): void {
  const own = style(element);
  if (own === undefined) {
    return;
  }
  const color = from.getPropertyValue('color');
  for (const property of from) {
    const value = from.getPropertyValue(property);
    // Inherited, and by themselves the text's own colour: written out they would paint everything inside in this one.
    if (!(FOLLOW_COLOR.has(property) && value === color)) {
      own.setProperty(property, value);
    }
  }
}

const FOLLOW_COLOR = new Set(['-webkit-text-fill-color', '-webkit-text-stroke-color', 'text-emphasis-color', '-webkit-text-emphasis-color']);

function shift(element: Element, x: number, y: number): void {
  const own = style(element);
  if (own !== undefined) {
    own.setProperty('translate', `${String(x)}px ${String(y)}px`);
  }
}

function style(element: Element): CSSStyleDeclaration | undefined {
  return 'style' in element && typeof element.style === 'object' ? (element.style as CSSStyleDeclaration) : undefined;
}

/** The frame a video shows now, or undefined when it has none or may not be read. */
function frameOf(video: HTMLVideoElement): string | undefined {
  if (video.videoWidth === 0) {
    return undefined;
  }
  return attempt(() => {
    const canvas = video.ownerDocument.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
  });
}

function overlaps(rect: DOMRect, region: PictureRegion): boolean {
  return rect.left < region.x + region.width && rect.right > region.x && rect.top < region.y + region.height && rect.bottom > region.y;
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

/** Whether the browser knows `selector` and `element` matches it. */
function matches(element: Element, selector: string): boolean {
  return attempt(() => element.matches(selector)) ?? false;
}

/** `text` without the characters no XML document may hold, escaped or not. */
function xmlText(text: string): string {
  // Exactly the control characters XML 1.0 forbids.
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function attempt<Value>(run: () => Value): Value | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}
