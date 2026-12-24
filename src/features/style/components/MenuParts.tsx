import { centralIcon } from '../../../ui/central/CentralIcon';
import { add as centralAdd, chevronDown as centralChevronDown } from '../../../ui/central/centralGeometry';
// The parts every dropdown in the style panel is built from: the chevron, the
// plus glyph, a radio menu item, dismissing an open menu, and the tooltip
// arrow's offset. Each section carried an identical copy of these.

import { useEffect, useState } from 'react';
import type { ComponentProps, CSSProperties, ReactNode, RefObject } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { MenuShell } from '../../../ui/Menu';

export const ChevronIcon = centralIcon(centralChevronDown);

export const PlusIcon = centralIcon(centralAdd);

export function MenuItem({ label, icon, selected, onClick }: { label: string; icon?: ReactNode; selected: boolean; onClick: () => void }) {
  return (
    <ControlMenuRow label={label} checked={selected} className={`embed-editor_display-menu-item ${selected ? 'is-selected' : ''}`} onClick={onClick}>
      {icon === undefined ? undefined : (
        <span className="embed-editor_display-menu-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {label}
    </ControlMenuRow>
  );
}

const UNDER_THE_BAR = { side: 'bottom', align: 'end', sideOffset: 4 } as const;

/**
 * The menu a style control's chevron opens, drawn inside the control (so the panel's own tokens and rules reach it) under its
 * end edge, or above it when the panel has no room below. The control is whatever element holds this.
 */
export function ControlMenu({
  onClose,
  className = 'embed-editor_display-menu',
  children,
}: {
  readonly onClose: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const [bar, setBar] = useState<HTMLElement | undefined>(undefined);
  return (
    <>
      <span hidden ref={(mark) => setBar(mark?.parentElement ?? undefined)} />
      {bar !== undefined && (
        <MenuShell
          open
          anchor={bar.querySelector<HTMLElement>('[aria-expanded="true"]') ?? undefined}
          container={bar}
          placeAt={bar}
          placement={UNDER_THE_BAR}
          label={undefined}
          onClose={onClose}
          className={className}
          layerClassName="embed-editor_menu-layer"
        >
          {() => children}
        </MenuShell>
      )}
    </>
  );
}

/** One row of a ControlMenu; `checked` makes it one of a single-choice list. The caller closes the menu with its choice. */
export function ControlMenuRow({ label, checked, ...props }: ComponentProps<'button'> & { readonly label: string; readonly checked?: boolean }) {
  return (
    <BaseMenu.Item
      nativeButton
      render={<button type="button" {...props} />}
      label={label}
      closeOnClick={false}
      {...(checked === undefined ? {} : { role: 'menuitemradio', 'aria-checked': checked })}
    />
  );
}

// While the menu is open, a press outside the control or Escape closes it.
export function useMenuDismiss({ open, rootRef, setOpen }: { open: boolean; rootRef: RefObject<HTMLDivElement>; setOpen: (open: boolean) => void }): void {
  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, rootRef, setOpen]);
}

/** A tooltip's arrow, `arrowRight` pixels from its right edge. */
export function tooltipArrowStyle(arrowRight: number): CSSProperties & { readonly '--tip-arrow-right': string } {
  return { '--tip-arrow-right': `${arrowRight}px` };
}
