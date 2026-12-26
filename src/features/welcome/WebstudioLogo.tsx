import type { CSSProperties } from 'react';
import { webstudioMarkPath } from '../../ui/iconPaths';

// The product's name beside its mark. The words are set in the interface's own face (Barlow, src/app/barlow.css),
// so the name is text and not drawn letters. Scales by width; `currentColor` so it inherits text color.
const PRODUCT_NAME = 'Webstudio';
const COMPANY_NAME = 'Voltedge';

export default function WebstudioLogo({
  width = 260,
  className,
  style,
}: {
  readonly width?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  return (
    <svg
      width={width}
      viewBox="0 0 2140 458"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={{ display: 'block', height: 'auto', ...style }}
      role="img"
      aria-label={`${COMPANY_NAME} ${PRODUCT_NAME}`}
    >
      <path d={webstudioMarkPath} fill="currentColor" />
      <text x="566" y="118" fontSize="96" fontWeight="600" letterSpacing="14" fill="currentColor" opacity="0.6">
        {COMPANY_NAME.toUpperCase()}
      </text>
      <text x="556" y="400" fontSize="330" fontWeight="600" letterSpacing="-6" fill="currentColor">
        {PRODUCT_NAME}
      </text>
    </svg>
  );
}
