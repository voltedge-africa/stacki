import React, { useState } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { assert } from '../../shared/core/assert';
import { LIMITS } from '../../shared/core/limits';
import { MenuShell, type MenuShellPlacement } from './Menu';
import { MoreIcon } from './Icons';
import { useShortcutTip } from './shortcutTip';

// The `⋯` that opens a short menu of things to do to the thing beside it.
//
// It portals to <body>, because the thing beside it is usually inside
// something that scrolls or clips, and a menu that gets cut off by its own row
// is worse than no menu. MenuShell (Menu.tsx) draws it, on Base UI's menu: the arrow keys
// move between the rows and typing goes to one. That is also why the rows are styled here rather than
// inherited: outside the panel, the app's base button rule centres them.

export interface MenuItem {
  readonly label: string;
  readonly icon?: React.ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** A key that does the same, told in the row's tooltip after a rest, never printed in the row (the rail's More menu has each panel's). */
  readonly shortcut?: string;
  /** The row is what is open now (the rail's active panel); it keeps a fill. */
  readonly current?: boolean;
  readonly onSelect?: () => void;
}
/**
 * A quiet, unclickable section above the rows: what the menu's thing is, as the Frontmatter manager's rows say how often
 * the page uses them.
 */
export interface MenuHeader {
  readonly content: React.ReactNode;
}
interface MoreMenuProps {
  readonly items?: readonly (MenuItem | false | undefined)[];
  readonly title?: string;
  readonly className?: string;
  readonly width?: number;
  /** What the button shows, when the menu is not the usual `⋯`. */
  readonly icon?: React.ReactNode;
  /**
   * Where the menu opens: `below` the button, its right edges aligned (the default), or
   * to its `right`, its bottom edges aligned, for a button on the window's left edge (the rail).
   */
  readonly side?: 'below' | 'right';
  readonly header?: MenuHeader | undefined;
}
export default function MoreMenu({ items, title = 'Options', className = '', width = 150, icon, side = 'below', header }: MoreMenuProps) {
  const [open, setOpen] = useState<'closed' | 'pointer' | 'keyboard'>('closed');
  const [button, setButton] = useState<HTMLButtonElement | undefined>(undefined);
  const close = () => setOpen('closed');

  assert((items?.length ?? 0) <= LIMITS.scanEntriesMax, 'MoreMenu: item limit exceeded');
  assert(width > 0, 'MoreMenu: positive menu width');
  const rows = (items || []).filter((item): item is MenuItem => Boolean(item));
  if (rows.length === 0 && header === undefined) {
    return undefined;
  }

  return (
    <>
      <button
        ref={(element) => setButton(element ?? undefined)}
        type="button"
        className={`more-menu-button ${className} ${open === 'closed' ? '' : 'is-open'}`}
        data-tooltip={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open !== 'closed'}
        onClick={(event) => {
          // The row underneath usually does something of its own — opens a
          // folder, picks an asset, starts a rename.
          event.stopPropagation();
          event.preventDefault();
          if (open === 'closed') {
            // A click with no pointer press behind it is Enter or Space.
            setOpen(event.detail === 0 ? 'keyboard' : 'pointer');
          } else {
            close();
          }
        }}
      >
        {icon ?? <MoreIcon size={13} />}
      </button>
      <MenuSurface
        open={open !== 'closed'}
        anchor={button}
        rows={rows}
        width={width}
        close={close}
        header={header?.content}
        side={side}
        focusFirst={open === 'keyboard'}
      />
    </>
  );
}

const PLACEMENTS: { readonly [S in 'below' | 'right']: MenuShellPlacement } = {
  // Right edges aligned under the button.
  below: { side: 'bottom', align: 'end', sideOffset: 4 },
  // Level with the button's bottom, so a menu opened from the foot of a column grows up.
  right: { side: 'right', align: 'end', sideOffset: 8 },
};

export interface MenuSurfaceProps {
  readonly open: boolean;
  readonly anchor: HTMLElement | undefined;
  readonly rows: readonly MenuItem[];
  readonly width: number;
  readonly close: () => void;
  /** Where the menu opens when that is not its anchor: the point of a right-click, or another button of the same control. */
  readonly at?: DOMRect | undefined;
  readonly side?: 'below' | 'right';
  /** Opened from the keyboard: focus starts on the first row. */
  readonly focusFirst?: boolean;
  /** MenuHeader's content, drawn above the rows. */
  readonly header?: React.ReactNode;
}
export function MenuSurface({ rows, width, close, open, anchor, at, side = 'below', focusFirst = false, header }: MenuSurfaceProps) {
  return (
    <MenuShell
      open={open}
      anchor={anchor}
      placeAt={at === undefined ? undefined : { getBoundingClientRect: () => at }}
      placement={PLACEMENTS[side]}
      label={undefined}
      onClose={close}
      focusFirst={focusFirst}
      className="more-menu"
      // A menu with a header is exactly `width` wide: the header's code lines end in an ellipsis rather than
      // widening the menu past the edge it was placed against.
      style={{ minWidth: width, ...(header === undefined ? {} : { width, maxWidth: width }) }}
    >
      {({ finish }) => (
        <>
          {header === undefined ? undefined : (
            <div className="more-menu-header" role="presentation">
              {header}
            </div>
          )}
          {rows.map((item) => (
            <MoreMenuRow key={item.label} item={item} close={close} finish={finish} />
          ))}
        </>
      )}
    </MenuShell>
  );
}

function MoreMenuRow({ item, close, finish }: { readonly item: MenuItem; readonly close: () => void; readonly finish: (action: () => void) => void }) {
  const { props, tip } = useShortcutTip(item.label, item.shortcut);
  const content = (
    <>
      {item.icon}
      <span className="more-menu-label">{item.label}</span>
    </>
  );
  const shared = {
    className: `more-menu-item ${item.danger ? 'is-danger' : ''} ${item.current ? 'is-current' : ''}`,
    ...(item.current ? { 'aria-current': 'true' as const } : {}),
    ...props,
  };
  return (
    <>
      {item.disabled ? (
        // Outside Base UI's list, so the arrow keys pass over it.
        <button type="button" role="menuitem" disabled {...shared}>
          {content}
        </button>
      ) : (
        <BaseMenu.Item
          nativeButton
          render={<button type="button" />}
          label={item.label}
          closeOnClick={false}
          onClick={(event) => {
            event.stopPropagation();
            props.onMouseLeave();
            finish(() => {
              close();
              item.onSelect?.();
            });
          }}
          {...shared}
        >
          {content}
        </BaseMenu.Item>
      )}
      {tip}
    </>
  );
}
