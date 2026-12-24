import { createElement, type ReactElement } from 'react';
import { assert } from '../../../shared/core/assert';
import type { IconProps } from '../IconBase';

/**
 * One shape of a drawing. Nearly all of them are the outline the set is made of (a path stroked in the interface color,
 * with round caps and joins, as wide as the drawing's own stroke), written as the path alone. Anything else is written
 * out: the element, its attributes, and the shapes inside it.
 */
export type CentralShape =
  | string
  | readonly [element: 'path' | 'circle' | 'rect' | 'g', attributes: Readonly<Record<string, string>>, ...inside: CentralShape[]];

export interface CentralGeometry {
  readonly name: string;
  readonly compact: readonly CentralShape[];
  readonly standard: readonly CentralShape[];
  // Optical correction in viewBox units, applied as one translate around the drawing so the Figma
  // geometry stays byte-identical to its source and every use of the icon is corrected at once.
  readonly opticalOffset?: { readonly x: number; readonly y: number };
}

const ICON_SIZES = [12, 16, 20, 24, 32] as const;
type IconSize = (typeof ICON_SIZES)[number];

export function centralIconSize(requested: number): IconSize {
  assert(Number.isFinite(requested), 'Icon size is finite');
  assert(requested > 0, 'Icon size is positive');
  // Round up to a common size so dense controls never lose legibility.
  return ICON_SIZES.find((size) => requested <= size) ?? 32;
}

// Shapes nest one or two deep (a clipped or faded group), so the recursion is bounded by the drawing.
function drawShape(shape: CentralShape, index: number): ReactElement {
  if (typeof shape === 'string') {
    return <path key={index} d={shape} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />;
  }
  const [element, attributes, ...inside] = shape;
  return createElement(element, { key: index, ...attributes }, ...inside.map(drawShape));
}

export function centralIcon(geometry: CentralGeometry, defaultSize: IconSize = 16) {
  return function CentralIcon({ size = defaultSize, className, style }: IconProps) {
    const pixels = centralIconSize(size);
    // Use the stronger of the two light outlines in small controls so they stay legible.
    const compact = pixels <= 16;
    const drawing = (compact ? geometry.compact : geometry.standard).map(drawShape);
    return (
      <svg
        width={pixels}
        height={pixels}
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth={compact ? 1.5 : 1}
        className={className}
        style={{ display: 'block', flexShrink: 0, pointerEvents: 'none', ...style }}
        aria-hidden="true"
        data-central-icon={geometry.name}
      >
        {geometry.opticalOffset === undefined ? drawing : <g transform={`translate(${geometry.opticalOffset.x} ${geometry.opticalOffset.y})`}>{drawing}</g>}
      </svg>
    );
  };
}
