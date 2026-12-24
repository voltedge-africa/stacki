// A button with a chevron beside it that opens a short menu of related actions:
// the welcome screen's "Open from folder ⌄" and the Apps panel's "Connect
// GitHub release ⌄". The menu drops from under the pair as one control, and
// holds only the alternatives: the main action is the button itself, so the
// menu never repeats it. The class names are the welcome screen's
// (src/app/styles.css), which hold the shared geometry; each place colors it
// in its own stylesheet.
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { assert } from '../../shared/core/assert';
import { ChevronDownIcon } from './Icons';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { MenuShell } from './Menu';

export interface SplitButtonItem {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
}

/** The menu is the pair's own lower half: its top edge lies on their bottom edge, and it is as wide as they are (styles.css). */
const ATTACHED_BELOW = { side: 'bottom', align: 'start', sideOffset: -1, crowded: 'stay' } as const;

/** Menu rows a split button holds: a few related actions, never a list. */
const SPLIT_ITEMS_MAX = 6;

export interface SplitButtonProps {
  readonly className: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly menuTitle: string;
  /** The alternatives to the main action, in menu order; never the main action itself. */
  readonly items: readonly SplitButtonItem[];
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export default function SplitButton(props: SplitButtonProps) {
  assert(props.items.length > 0, 'A split button has a menu');
  assert(props.items.length <= SPLIT_ITEMS_MAX, 'A split button menu is short');
  assert(
    props.items.every((item) => item.label !== props.label),
    'A split button menu holds the alternatives, not the main action',
  );
  const [open, setOpen] = useState(false);
  // How the menu was opened. Only a keyboard open moves focus into it: a
  // pointer open that focused the first row drew its focus ring at once, a
  // ring that says "you are here" to someone who is not using the keyboard.
  const [openedBy, setOpenedBy] = useState<'keyboard' | 'pointer'>('pointer');
  const [group, setGroup] = useState<HTMLDivElement | undefined>(undefined);
  const [trigger, setTrigger] = useState<HTMLButtonElement | undefined>(undefined);
  const menuId = useId();
  const openByKeyboard = () => {
    setOpenedBy('keyboard');
    setOpen(true);
  };
  return (
    <div className="welcome-split-button" ref={(element) => setGroup(element ?? undefined)}>
      <button
        className={props.className}
        disabled={props.disabled}
        onClick={() => {
          setOpen(false);
          props.onClick();
        }}
      >
        {props.icon}
        {props.label}
      </button>
      <button
        ref={(element) => setTrigger(element ?? undefined)}
        className={`welcome-split-arrow ${props.className}`}
        disabled={props.disabled}
        aria-label={props.menuTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          if (open) {
            setOpen(false);
          } else if (event.detail === 0) {
            // Enter or Space: a click with no pointer presses behind it.
            openByKeyboard();
          } else {
            setOpenedBy('pointer');
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openByKeyboard();
          }
        }}
      >
        <ChevronDownIcon size={12} />
      </button>
      <MenuShell
        open={open}
        anchor={trigger}
        within={group}
        container={group}
        placeAt={group}
        placement={ATTACHED_BELOW}
        label={props.menuTitle}
        onClose={() => setOpen(false)}
        focusFirst={openedBy === 'keyboard'}
        className="welcome-split-menu"
        layerClassName="welcome-split-layer"
        id={menuId}
      >
        {({ finish }) =>
          props.items.map((item) => (
            <BaseMenu.Item
              key={item.label}
              nativeButton
              render={<button type="button" />}
              label={item.label}
              closeOnClick={false}
              onClick={() =>
                finish(() => {
                  setOpen(false);
                  item.onSelect();
                })
              }
            >
              {item.icon}
              {item.label}
            </BaseMenu.Item>
          ))
        }
      </MenuShell>
    </div>
  );
}
