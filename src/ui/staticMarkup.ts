// An icon as text: the markup React would draw for it, for the hosts that own their DOM and so cannot hold a React
// element (a CodeMirror widget, a contenteditable chip, a CSS mask).
//
// Why not `react-dom/server`: it is a second React renderer, about 60 KB of code the start screen evaluated for a dozen
// 12px drawings. An icon is a pure function of its props down to a few SVG elements, so reading the element tree is
// enough. What it does not cover it refuses out loud: a component that uses a hook throws React's own error, and an
// attribute or element kind it does not know fails an assertion naming it, instead of writing markup that is quietly wrong.
import { Fragment, isValidElement, type ReactNode } from 'react';
import { assert } from '../../shared/core/assert';

type Properties = Readonly<Record<string, unknown>>;

/** The SVG and HTML attributes React writes under another name than the prop's. */
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  className: 'class',
  clipPath: 'clip-path',
  clipRule: 'clip-rule',
  fillOpacity: 'fill-opacity',
  fillRule: 'fill-rule',
  stopColor: 'stop-color',
  stopOpacity: 'stop-opacity',
  strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeMiterlimit: 'stroke-miterlimit',
  strokeOpacity: 'stroke-opacity',
  strokeWidth: 'stroke-width',
};
/** Attributes whose own name has capitals, written as they are. */
const ATTRIBUTES_AS_WRITTEN = new Set([
  'viewBox',
  'gradientUnits',
  'gradientTransform',
  'patternUnits',
  'maskUnits',
  'clipPathUnits',
  'preserveAspectRatio',
  'pathLength',
]);
/** Style properties React writes without a unit. */
const STYLES_UNITLESS = new Set([
  'flexShrink',
  'flexGrow',
  'opacity',
  'fillOpacity',
  'strokeOpacity',
  'strokeWidth',
  'zIndex',
  'scale',
  'fontWeight',
  'lineHeight',
]);

/** The markup of `node`, character for character what `renderToStaticMarkup` writes for it (test/renderer/ui/staticMarkup.test.ts). */
export function staticMarkup(node: ReactNode): string {
  return markupOf(node);
}

// Takes `unknown`, because what a component returned is not known until it is looked at.
// eslint-disable-next-line webstudio/bounded-recursion -- a drawing is our own components a few elements deep, as React draws them.
function markupOf(node: unknown): string {
  if (node === undefined || node === null || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return escaped(String(node));
  }
  if (Array.isArray(node)) {
    return node.map((child: unknown) => markupOf(child)).join('');
  }
  assert(isValidElement<Properties>(node), 'staticMarkup: a drawing is elements, text and lists of them');
  const { type, props } = node;
  if (type === Fragment) {
    return markupOf(props['children']);
  }
  if (typeof type === 'function') {
    const drawn: unknown = Reflect.apply(type, undefined, [props]);
    return markupOf(drawn);
  }
  assert(typeof type === 'string', 'staticMarkup: an icon is made of plain function components and elements');
  const attributes = Object.entries(props).map(([name, value]) => attributeMarkup(name, value));
  return `<${type}${attributes.join('')}>${markupOf(props['children'])}</${type}>`;
}

function attributeMarkup(name: string, value: unknown): string {
  if (name === 'children' || value === undefined || value === null) {
    return '';
  }
  if (name === 'style') {
    const style = styleText(value);
    return style.length === 0 ? '' : ` style="${escaped(style)}"`;
  }
  const isPlain = /^[a-z][a-z0-9-]*$/.test(name) || ATTRIBUTES_AS_WRITTEN.has(name);
  const written = isPlain ? name : ATTRIBUTE_NAMES[name];
  assert(written !== undefined, `staticMarkup: the attribute ${name} has a known written name`);
  assert(typeof value === 'string' || typeof value === 'number', `staticMarkup: ${name} holds text or a number`);
  return ` ${written}="${escaped(String(value))}"`;
}

function styleText(style: unknown): string {
  assert(typeof style === 'object', 'staticMarkup: a style is an object');
  assert(style !== null, 'staticMarkup: a style that is absent was left out');
  return Object.entries(style)
    .filter(([, value]: readonly [string, unknown]) => value !== undefined && value !== null && value !== '' && typeof value !== 'boolean')
    .map(([name, value]: readonly [string, unknown]) => {
      const property = name.startsWith('--') ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      const isLength = typeof value === 'number' && value !== 0 && !name.startsWith('--') && !STYLES_UNITLESS.has(name);
      return `${property}:${String(value).trim()}${isLength ? 'px' : ''}`;
    })
    .join(';');
}

const ESCAPES: Readonly<Record<string, string>> = { '"': '&quot;', '&': '&amp;', "'": '&#x27;', '<': '&lt;', '>': '&gt;' };

function escaped(text: string): string {
  return text.replace(/["&'<>]/g, (character) => ESCAPES[character] ?? character);
}
