// The shared Menu: a rounded popover of rows, the way the model, effort, mode and chat menus
// of the AI panel are drawn. It is generic: it knows rows, not what they choose.
//
// A row is an item (title, optional muted description, optional "Recommended" style pill,
// a number or key told in a tooltip after a rest (never printed in the row), a blue check on the chosen one), a submenu (current value and
// a chevron that opens a menu to the side), a toggle (a switch at the end) or, between
// them, a heading, a muted note or a divider. `menuModel.ts` holds the row types and the
// keyboard model; this file draws them.
//
// Base UI's menu supplies the behaviour (MenuShell, below): Up/Down/Home/End move, Right opens a submenu and Left closes it,
// typing goes to the row that starts with it, a hovered row takes the focus, and a hovered submenu row opens after a short
// delay and closes after one, with a safe path for a pointer crossing the corner. The app adds what its rows promise: a digit
// chooses the row with that `numberKey`, a letter the row with that `accelerator`, Enter and Space choose, a menu opens on its
// checked row, and Tab closes. Focus is real focus on the row buttons, so a screen reader hears the row, its description and
// whether it is checked. The check ends the row, so icons line up on the left.
//
// Usage: keep `open` and the anchor in the caller (useMenuTrigger does both) and pass the rows.
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ComponentProps, CSSProperties, KeyboardEvent, ReactNode, RefCallback, RefObject } from 'react';
import { DirectionProvider } from '@base-ui/react/direction-provider';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { assert } from '../../shared/core/assert';
import { popupMotionStyle, usePopoverLayer, type PopupActions } from './Popup';
import { usePopupLifecycle } from './popupLifecycle';
import { PopupScopeContext } from './popupScope';
import { CheckIcon, ChevronRightIcon } from './Icons';
import { centralIcon } from './central/CentralIcon';
import { info as centralInfo } from './central/centralGeometry';
import { assertMenuEntries, decideKey, initialIndex, isMenuRow, MENU_EDGE_PX, MENU_GAP_PX, placeInfoTip, revealScrollTop } from './menuModel';
import { tooltipHost, useDelayedPlacement, type TooltipAnchor, type TooltipSide } from './delayedTooltip';
import FittedTooltip from './FittedTooltip';
import { useShortcutTip } from './shortcutTip';
import type { MenuEntry, MenuPlacement, MenuRow } from './menuModel';
import './menu.css';
import './popup.css';

export type { MenuEntry, MenuItem, MenuSubmenu, MenuToggle, MenuHeading, MenuNote, MenuDivider, MenuPlacement } from './menuModel';

const InfoIcon = centralIcon(centralInfo, 12);

export interface MenuProps {
  readonly open: boolean;
  /** The element the menu opens from; it also gets focus back when the menu closes. */
  readonly anchor: HTMLElement | undefined;
  readonly entries: readonly MenuEntry[];
  /** The menu's accessible name. */
  readonly label: string;
  readonly onClose: () => void;
  readonly placement?: MenuPlacement;
  /** The narrowest the menu may be, in pixels. */
  readonly widthPxMin?: number;
  readonly className?: string;
}

export default function Menu(props: MenuProps) {
  assertMenuEntries(props.entries);
  return (
    <MenuShell
      open={props.open}
      anchor={props.anchor}
      label={props.label}
      onClose={props.onClose}
      className={`menu-surface ${props.className ?? ''}`}
      style={{ minWidth: Math.max(props.widthPxMin ?? MENU_WIDTH_PX_MIN, 0) }}
      placement={PLACEMENTS[props.placement ?? 'below-start']}
    >
      {(actions, surface) => <MenuRows entries={props.entries} surface={surface} autoFocus closeAll={() => actions.finish(props.onClose)} />}
    </MenuShell>
  );
}

/** The open state and the anchor a button needs to drive a Menu. */
export function useMenuTrigger() {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | undefined>(undefined);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const close = useCallback(() => setOpen(false), []);
  const ref = useCallback<RefCallback<HTMLElement>>((element) => setAnchor(element ?? undefined), []);
  return { open, anchor, ref, toggle, close };
}

const MENU_WIDTH_PX_MIN = 220;
const SUBMENU_WIDTH_PX_MIN = 240;
const COLLISIONS = {
  flip: { side: 'flip', align: 'shift', fallbackAxisSide: 'none' },
  shift: { side: 'shift', align: 'shift', fallbackAxisSide: 'none' },
  stay: { side: 'none', align: 'none', fallbackAxisSide: 'none' },
} as const;

/** Which side of its anchor a menu opens on, which edges line up, and how far it stands off. */
export interface MenuShellPlacement {
  readonly side: 'top' | 'bottom' | 'right' | 'inline-end';
  readonly align: 'start' | 'end';
  readonly sideOffset: number;
  readonly alignOffset?: number;
  /**
   * What it does with no room there: `flip` to the other side (the default), `shift` along until it fits (a menu at the
   * pointer), or `stay`, for a menu that is one piece with what it opens from (a split button).
   */
  readonly crowded?: keyof typeof COLLISIONS;
}

// A submenu overlaps its parent's padding so the pointer crosses no dead gap on the way over, and lines its first row up
// with the row that opened it (the menu's own padding).
const PLACEMENTS: { readonly [P in MenuPlacement]: MenuShellPlacement } = {
  'below-start': { side: 'bottom', align: 'start', sideOffset: MENU_GAP_PX },
  'below-end': { side: 'bottom', align: 'end', sideOffset: MENU_GAP_PX },
  'above-start': { side: 'top', align: 'start', sideOffset: MENU_GAP_PX },
  'above-end': { side: 'top', align: 'end', sideOffset: MENU_GAP_PX },
  'right-start': { side: 'inline-end', align: 'start', sideOffset: -4, alignOffset: -6 },
};

export interface MenuShellProps {
  readonly open: boolean;
  readonly anchor: HTMLElement | undefined;
  readonly label: string | undefined;
  readonly onClose: () => void;
  readonly placement: MenuShellPlacement;
  readonly className: string;
  readonly style?: CSSProperties | undefined;
  readonly id?: string | undefined;
  /** What the menu is placed against, when that is not its anchor (the point of a right-click, a whole split button). */
  readonly placeAt?: HTMLElement | { readonly getBoundingClientRect: () => DOMRect } | undefined;
  /** As Popup's: a press inside this element is not an outside press. */
  readonly within?: HTMLElement | undefined;
  /** As Popup's: for a menu at the pointer, which a scroll elsewhere leaves where it is. */
  readonly keepOnScroll?: boolean;
  /** Drawn inside this element rather than in the popup layer. */
  readonly container?: HTMLElement | undefined;
  /** Focus starts on the first row (a menu opened from the keyboard) rather than on the menu itself. */
  readonly focusFirst?: boolean;
  /** The class of the placed box around the surface; its z-index is the menu's place among the app's layers. */
  readonly layerClassName?: string;
  readonly children: (actions: PopupActions, surface: MenuSurfaceState) => ReactNode;
}

type MenuKeyEvent = KeyboardEvent<HTMLElement>;
/** How the rows hear a key before Base UI does. On the surface, not the rows: focus rests there once the pointer leaves. */
type MenuKeys = (handler: (event: MenuKeyEvent) => void) => void;
/** What the rows are told about the surface they are drawn in. */
export interface MenuSurfaceState {
  readonly keys: MenuKeys;
  /** The menu is taller than its room and scrolls. */
  readonly capped: boolean;
}

/**
 * What every menu in the app is drawn with. Base UI's menu gives the keys, the highlight, submenus, ARIA and the placement; the
 * app's popover rules (usePopoverLayer, Popup.tsx) decide when it closes, what it stacks above, where focus returns and how it
 * moves. So Base UI never closes a menu itself: its request is refused and the app's own rule answers, and a menu nests in the
 * app's popups like any popover. MoreMenu.tsx and SplitButton.tsx draw their own rows in it.
 */
export function MenuShell(props: MenuShellProps) {
  const lifecycle = usePopupLifecycle({ open: props.open }, props.onClose);
  if (lifecycle.phase === 'closed') {
    return undefined;
  }
  const direction = document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
  return (
    <DirectionProvider direction={direction}>
      <BaseMenu.Root
        open
        modal={false}
        onOpenChange={(_open, details) => {
          details.cancel();
          details.allowPropagation(); // The app's own listeners, on the document, hear Escape after Base UI.
        }}
      >
        <MenuShellSurface {...props} lifecycle={lifecycle} />
      </BaseMenu.Root>
    </DirectionProvider>
  );
}

type Lifecycle = ReturnType<typeof usePopupLifecycle>;

function MenuShellSurface(props: Omit<MenuShellProps, 'open' | 'onClose'> & { readonly lifecycle: Lifecycle }) {
  const { lifecycle, placement } = props;
  const [surface, setSurface] = useSurface();
  const positioner = useRef<HTMLDivElement>(null);
  const heard = useRef<Parameters<MenuKeys>[0] | undefined>(undefined);
  const keys: MenuKeys = (handler) => {
    heard.current = handler;
  };
  const layer = usePopoverLayer(surface, {
    phase: lifecycle.phase,
    actions: lifecycle,
    role: 'menu',
    anchor: props.anchor,
    within: props.within,
    keepOnScroll: props.keepOnScroll === true,
    positioner,
  });
  const capped = useCapped(surface);
  useEffect(() => {
    if (props.focusFirst === true) {
      surface.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    }
  }, [surface, props.focusFirst]);
  const container = props.container ?? layer.container;
  if (container === undefined) {
    return undefined;
  }
  return (
    <BaseMenu.Portal container={container}>
      <BaseMenu.Positioner
        ref={positioner}
        className={props.layerClassName ?? 'menu-layer'}
        anchor={props.placeAt ?? props.anchor}
        positionMethod="fixed"
        side={placement.side}
        align={placement.align}
        sideOffset={placement.sideOffset}
        alignOffset={placement.alignOffset ?? 0}
        collisionPadding={MENU_EDGE_PX}
        collisionAvoidance={COLLISIONS[placement.crowded ?? 'flip']}
      >
        <BaseMenu.Popup
          ref={setSurface}
          {...(props.id === undefined ? {} : { id: props.id })}
          data-popup="popover"
          data-popup-phase={lifecycle.phase}
          className={`popup-surface menu-shell ${capped ? 'is-capped ' : ''}${props.className}`}
          style={{ ...props.style, ...popupMotionStyle() }}
          aria-label={props.label}
          onKeyDownCapture={(event) => {
            if (heard.current !== undefined) {
              heard.current(event);
            } else if (event.key === 'Tab') {
              // Focus must not wander into the page behind a menu.
              event.preventDefault();
              event.stopPropagation();
              lifecycle.close();
            }
          }}
          finalFocus={false}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <PopupScopeContext.Provider value={layer.scope}>{props.children(lifecycle, { keys, capped })}</PopupScopeContext.Provider>
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

// The surface as a ref object that is a new one when its element is: Base UI's portal draws the element a commit after the
// menu opens, and the layer's effects must run again when it is there.
function useSurface(): readonly [RefObject<HTMLDivElement>, RefCallback<HTMLDivElement>] {
  const [element, setElement] = useState<HTMLDivElement | undefined>(undefined);
  // eslint-disable-next-line stacki/no-null -- React's ref objects hold null while there is no element.
  const surface = useMemo<RefObject<HTMLDivElement>>(() => ({ current: element ?? null }), [element]);
  const attach = useCallback<RefCallback<HTMLDivElement>>((next) => setElement(next ?? undefined), []);
  return [surface, attach];
}

// Whether the menu is taller than the room beside its anchor (menu.css caps it there) and so scrolls. Only then does it keep a
// scrollbar's room: a menu that fits is drawn without that strip.
function useCapped(surface: RefObject<HTMLDivElement>): boolean {
  const [capped, setCapped] = useState(false);
  useLayoutEffect(() => {
    const element = surface.current;
    if (element === null || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const measure = (): void => setCapped(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [surface]);
  return capped;
}

// How long the pointer must rest on a submenu row before it opens, and how long it may sit on
// another row before the open one closes; long enough to cross a corner, short enough to feel direct.
const SUBMENU_OPEN_DELAY_MS = 120;
const SUBMENU_CLOSE_DELAY_MS = 160;

interface OpenSubmenu {
  readonly index: number;
  /** Whether focus moves into the submenu (opened by key or click) or stays on its row (opened by hover). */
  readonly focusInto: boolean;
}
interface RowsProps {
  readonly entries: readonly MenuEntry[];
  readonly surface: MenuSurfaceState;
  readonly autoFocus: boolean;
  readonly closeAll: () => void;
}

function MenuRows({ entries, surface, autoFocus, closeAll }: RowsProps) {
  const rowRefs = useRef<(HTMLButtonElement | undefined)[]>([]);
  const [submenu, setSubmenu] = useState<OpenSubmenu | undefined>(undefined);
  const hasIcons = entries.some((entry) => isMenuRow(entry) && entry.icon !== undefined);
  useOpenedOnRow(rowRefs, entries, { autoFocus, capped: surface.capped });
  const choose = (entry: MenuRow, index: number): void => {
    if (entry.kind === 'submenu') {
      setSubmenu({ index, focusInto: true });
    } else if (entry.kind === 'toggle') {
      entry.onChange(!entry.on);
    } else {
      entry.onSelect();
      if (entry.keepOpen !== true) {
        closeAll();
      }
    }
  };
  // The keys the app decides; every other key goes on to Base UI. Heard on the way down, before Base UI's own handling.
  surface.keys((event) => {
    // A submenu is drawn in its own portal but belongs to this tree, so its keys pass through here.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
      return;
    }
    if (MOVING_KEYS.has(event.key)) {
      return;
    }
    const focusedIndex = rowRefs.current.findIndex((row) => row !== undefined && row === document.activeElement);
    const decision = decideKey(entries, focusedIndex < 0 ? undefined : focusedIndex, openingKey(event.key), event);
    switch (decision.kind) {
      case 'choose':
      case 'open-submenu': {
        const entry = entries[decision.index];
        if (entry !== undefined && isMenuRow(entry)) {
          event.preventDefault();
          event.stopPropagation();
          choose(entry, decision.index);
        }
        return;
      }
      case 'close':
        event.preventDefault();
        event.stopPropagation();
        closeAll();
        return;
      case 'focus':
      case 'close-submenu':
      case 'ignore':
        return;
      default: {
        const exhaustive: never = decision;
        return exhaustive;
      }
    }
  });
  return (
    <div
      className="menu-rows"
      role="presentation"
      // Space activates a button on key release; the keydown already chose, so the release must not choose again.
      onKeyUp={(event) => {
        if (event.key === ' ') {
          event.preventDefault();
        }
      }}
    >
      {entries.map((entry, index) => {
        if (!isMenuRow(entry)) {
          return <StaticEntry key={entry.id} entry={entry} />;
        }
        const buttonRef: RefCallback<HTMLButtonElement> = (element) => {
          rowRefs.current[index] = element ?? undefined;
        };
        const row = {
          hasIcons,
          buttonRef,
          onChoose: () => choose(entry, index),
        };
        if (entry.kind === 'submenu' && entry.disabled !== true) {
          return (
            <SubmenuRow
              key={entry.id}
              entry={entry}
              row={row}
              state={submenu?.index === index ? submenu : undefined}
              onState={(focusInto) =>
                setSubmenu((current) => (focusInto === undefined ? (current?.index === index ? undefined : current) : { index, focusInto }))
              }
              closeAll={closeAll}
            />
          );
        }
        return <RowButton key={entry.id} entry={entry} expanded={false} {...row} />;
      })}
    </div>
  );
}

// Moving between rows, and closing a submenu, are Base UI's.
const MOVING_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

// Right opens a submenu; where reading runs right to left the submenu is on the left, and so is its key.
function openingKey(key: string): string {
  if (document.documentElement.dir !== 'rtl') {
    return key;
  }
  return key === 'ArrowLeft' ? 'ArrowRight' : key === 'ArrowRight' ? 'ArrowLeft' : key;
}

// A long menu (a catalog of models) opens on its checked row, in the middle of the box so its neighbours show, whether it took
// focus or was opened by hover. Both wait: Base UI knows its rows only after the first layout, and a menu can scroll only once
// it was found too tall for its room.
function useOpenedOnRow(
  rowRefs: RefObject<(HTMLButtonElement | undefined)[]>,
  entries: readonly MenuEntry[],
  { autoFocus, capped }: { readonly autoFocus: boolean; readonly capped: boolean },
): void {
  const first = useRef(initialIndex(entries));
  useEffect(() => {
    if (autoFocus && first.current !== undefined) {
      rowRefs.current?.[first.current]?.focus({ preventScroll: true });
    }
    // Focus is taken once, when the menu opens, or when a key or a press steps into a submenu a hover had opened; later entry
    // changes must not steal it back.
  }, [autoFocus, rowRefs]);
  useLayoutEffect(() => {
    const row = first.current === undefined ? undefined : rowRefs.current?.[first.current];
    if (capped && row !== undefined) {
      revealRow(row);
    }
  }, [capped, rowRefs]);
}

interface SubmenuRowProps {
  readonly entry: Extract<MenuRow, { readonly kind: 'submenu' }>;
  readonly row: Pick<RowButtonProps, 'hasIcons' | 'buttonRef' | 'onChoose'>;
  readonly state: OpenSubmenu | undefined;
  readonly onState: MenuShellSubmenuProps['onState'];
  readonly closeAll: () => void;
}

function SubmenuRow({ entry, row, state, onState, closeAll }: SubmenuRowProps) {
  const anchor = useRef<HTMLButtonElement | undefined>(undefined);
  // A choice inside closes the whole tree. Focus steps back to this row first, where the menu's own closing finds it and
  // returns it to what opened the menu.
  const closeTree = (): void => {
    anchor.current?.focus({ preventScroll: true });
    closeAll();
  };
  return (
    <MenuShellSubmenu
      open={state !== undefined}
      onState={onState}
      label={entry.label}
      className="menu-surface"
      style={{ minWidth: SUBMENU_WIDTH_PX_MIN }}
      trigger={(attach) => (
        <RowButton
          entry={entry}
          expanded={state !== undefined}
          {...row}
          buttonRef={(element) => {
            row.buttonRef(element);
            anchor.current = element ?? undefined;
            attach(element);
          }}
        />
      )}
    >
      {(_actions, surface) => <MenuRows entries={entry.entries} surface={surface} autoFocus={state?.focusInto === true} closeAll={closeTree} />}
    </MenuShellSubmenu>
  );
}

export interface MenuShellSubmenuProps extends Pick<MenuShellProps, 'className' | 'style' | 'layerClassName' | 'children'> {
  readonly open: boolean;
  /** Opens the submenu, saying whether focus moves into it (a key or a press) or stays on its row (a hover); undefined closes it. */
  readonly onState: (focusInto: boolean | undefined) => void;
  readonly label: string;
  /** Draws the row, a `Menu.SubmenuTrigger`, and hands over its element. */
  readonly trigger: (attach: RefCallback<HTMLButtonElement>) => ReactNode;
}

/** A menu that opens beside a row of the MenuShell it is drawn in: on hover, a press, or the arrow key that points at it. */
export function MenuShellSubmenu({ open, onState, trigger, ...surface }: MenuShellSubmenuProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | undefined>(undefined);
  const attach = useCallback<RefCallback<HTMLButtonElement>>((element) => setAnchor(element ?? undefined), []);
  const lifecycle = usePopupLifecycle({ open }, () => onState(undefined));
  return (
    <BaseMenu.SubmenuRoot
      open={open}
      onOpenChange={(next, details) => {
        if (details.reason === 'outside-press' || details.reason === 'escape-key' || details.reason === 'focus-out') {
          details.cancel(); // The app's popover rules decide these (MenuShell).
          details.allowPropagation();
        } else {
          onState(next ? details.reason !== 'trigger-hover' : undefined);
        }
      }}
    >
      {trigger(attach)}
      {lifecycle.phase !== 'closed' && <MenuShellSurface {...surface} lifecycle={lifecycle} anchor={anchor} placement={PLACEMENTS['right-start']} />}
    </BaseMenu.SubmenuRoot>
  );
}

// Scrolls the menu box that holds `row` so the row is in the middle. A box that does not scroll is left alone.
function revealRow(row: HTMLElement): void {
  const box = row.closest<HTMLElement>('.menu-surface');
  if (box === null) {
    return;
  }
  if (box.scrollHeight > box.clientHeight) {
    box.scrollTop = revealScrollTop(
      { scrollTop: box.scrollTop, height: box.clientHeight, contentHeight: box.scrollHeight },
      { top: offsetWithin(row, box), height: row.offsetHeight },
      'center',
    );
  }
}

// The row's top in the box's content, from layout offsets: a menu scales in as it opens (popup.css), so a box read
// through getBoundingClientRect then is a few percent short, and deep in a long list that is hundreds of pixels.
function offsetWithin(row: HTMLElement, box: HTMLElement): number {
  let top = 0;
  let element: Element | undefined = row;
  // Bounded by the row's ancestors: each step moves to an element strictly above the last.
  while (element instanceof HTMLElement && element !== box) {
    top += element.offsetTop;
    element = element.offsetParent ?? undefined;
  }
  if (element === box) {
    return top;
  }
  // The box is not on the row's offset chain (it is not positioned): measure, unscaled by the opening motion.
  return row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
}

function StaticEntry({ entry }: { readonly entry: Exclude<MenuEntry, MenuRow> }): ReactNode {
  switch (entry.kind) {
    case 'heading':
      return (
        <div role="presentation" className="menu-heading">
          {entry.label}
        </div>
      );
    case 'note':
      return (
        <div role="presentation" className="menu-note">
          {entry.text}
        </div>
      );
    case 'divider':
      return <div role="separator" className="menu-divider" />;
    default: {
      const exhaustive: never = entry;
      return exhaustive;
    }
  }
}

interface RowButtonProps {
  readonly entry: MenuRow;
  readonly hasIcons: boolean;
  readonly expanded: boolean;
  readonly buttonRef: RefCallback<HTMLButtonElement>;
  readonly onChoose: () => void;
}

function RowButton({ entry, hasIcons, expanded, buttonRef, onChoose }: RowButtonProps) {
  const classes = ['menu-row'];
  if (entry.kind === 'item' && entry.danger === true) {
    classes.push('is-danger');
  }
  if (expanded) {
    classes.push('is-open');
  }
  assert(entry.label.length > 0, 'Menu: every row has a label');
  const infoText = entry.kind === 'submenu' ? undefined : entry.info;
  const tip = useDelayedPlacement(placeTipFor);
  // The row's own explanation, told after a rest on the row itself (not on a mark), beside the menu like the info tip.
  const rowTipText = entry.kind === 'item' ? entry.tooltip : undefined;
  const rowTip = useDelayedPlacement(placeTipFor);
  // A row's key (its shortcut, or the digit that chooses it) is told in a tip after a rest, never printed in the row.
  const key = entry.kind === 'item' ? (entry.shortcut ?? (entry.numberKey === undefined ? undefined : String(entry.numberKey))) : undefined;
  const keyTip = useShortcutTip(entry.label, key);
  // The row's own element, to draw its info tip inside the open modal (tooltipHost).
  const rowElement = useRef<HTMLButtonElement | undefined>(undefined);
  // One stable ref: a new one on every render would take the row out of Base UI's list and put it back each time.
  const attached = useRef(buttonRef);
  attached.current = buttonRef;
  const attachRow = useCallback<RefCallback<HTMLButtonElement>>((element) => {
    rowElement.current = element ?? undefined;
    attached.current(element);
  }, []);
  return (
    <RowElement
      entry={entry}
      ref={attachRow}
      className={classes.join(' ')}
      onClick={(event) => {
        event.stopPropagation();
        onChoose();
      }}
      aria-keyshortcuts={keyTip.props['aria-keyshortcuts']}
      onMouseEnter={(event) => {
        keyTip.props.onMouseEnter(event);
        if (rowTipText !== undefined) {
          rowTip.show(event.currentTarget);
        }
      }}
      onFocus={(event) => {
        keyTip.props.onFocus(event);
        if (rowTipText !== undefined) {
          rowTip.show(event.currentTarget);
        }
        // Keyboard focus explains the row at once; a pointer's hover-focus waits for the mark (below).
        if (infoText !== undefined && isKeyboardFocus(event.currentTarget)) {
          const mark = event.currentTarget.querySelector<HTMLElement>('.menu-info');
          if (mark !== null) {
            tip.showNow(mark);
          }
        }
      }}
      onBlur={() => {
        tip.hide();
        rowTip.hide();
        keyTip.props.onBlur();
      }}
      onMouseLeave={() => {
        tip.hide();
        rowTip.hide();
        keyTip.props.onMouseLeave();
      }}
    >
      {hasIcons && <span className="menu-icon">{entry.icon}</span>}
      <span className="menu-text">
        <span className="menu-title">
          <span className="menu-label">{entry.label}</span>
          {entry.kind === 'item' && entry.pill !== undefined && <span className="menu-pill">{entry.pill}</span>}
        </span>
        {entry.description !== undefined && <span className="menu-description">{entry.description}</span>}
      </span>
      <RowEnd entry={entry} onMarkEnter={infoText === undefined ? undefined : tip.show} onMarkLeave={tip.hide} />
      {infoText !== undefined && tip.value !== undefined && createPortal(<InfoTip text={infoText} target={tip.value} />, tooltipHost(rowElement.current))}
      {rowTipText !== undefined &&
        rowTip.value !== undefined &&
        createPortal(<InfoTip text={rowTipText} target={rowTip.value} />, tooltipHost(rowElement.current))}
      {keyTip.tip}
    </RowElement>
  );
}

// The row's button, in the part of Base UI's menu it plays. A disabled row is a plain disabled button outside Base UI's list, so
// the arrow keys pass over it; Base UI would stop on it.
const RowElement = forwardRef<HTMLButtonElement, ComponentProps<'button'> & { readonly entry: MenuRow }>(function RowElement({ entry, ...props }, ref) {
  if (entry.disabled === true) {
    return <button {...props} ref={ref} type="button" disabled {...rowSemantics(entry)} />;
  }
  const button = <button type="button" {...props} />;
  if (entry.kind === 'submenu') {
    return (
      <BaseMenu.SubmenuTrigger ref={ref} nativeButton render={button} label={entry.label} delay={SUBMENU_OPEN_DELAY_MS} closeDelay={SUBMENU_CLOSE_DELAY_MS} />
    );
  }
  return <BaseMenu.Item ref={ref} nativeButton render={button} label={entry.label} closeOnClick={false} {...rowSemantics(entry)} />;
});

// Why not the native `title`: the operating system draws it, late, in its own place, and not at all over
// some popups. The tip is the app's own, drawn on the body so the menu's scroll and clip never cut it.
// The tip is anchored to the menu's edge, level with the mark, so it sits beside the menu and never over a row. The side
// (`placeInfoTip`) is only the one tried first: FittedTooltip flips it, and shifts it up or down, to stay inside the window.
interface InfoTipTarget {
  readonly side: TooltipSide;
  readonly anchor: TooltipAnchor;
}

function placeTipFor(mark: HTMLElement): InfoTipTarget {
  const menu = (mark.closest('.menu-surface') ?? mark).getBoundingClientRect();
  const box = mark.getBoundingClientRect();
  const { side } = placeInfoTip(menu, box, window.innerWidth);
  return { side, anchor: { left: side === 'right' ? menu.right : menu.left, width: 0, top: box.top, bottom: box.bottom } };
}

function isKeyboardFocus(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
}

function InfoTip({ text, target }: { readonly text: string; readonly target: InfoTipTarget }) {
  return (
    <FittedTooltip className="menu-info-tip" role="tooltip" anchor={target.anchor} preferred={target.side}>
      {text}
    </FittedTooltip>
  );
}

function rowSemantics(entry: MenuRow) {
  switch (entry.kind) {
    case 'item':
      if (entry.checked === undefined) {
        return { role: 'menuitem' as const };
      }
      return entry.checkRole === 'checkbox'
        ? { role: 'menuitemcheckbox' as const, 'aria-checked': entry.checked }
        : { role: 'menuitemradio' as const, 'aria-checked': entry.checked };
    case 'toggle':
      return { role: 'menuitemcheckbox' as const, 'aria-checked': entry.on };
    case 'submenu':
      return { role: 'menuitem' as const, 'aria-haspopup': 'menu' as const, 'aria-expanded': false };
    default: {
      const exhaustive: never = entry;
      return exhaustive;
    }
  }
}

function RowEnd({
  entry,
  onMarkEnter,
  onMarkLeave,
}: {
  readonly entry: MenuRow;
  readonly onMarkEnter: ((mark: HTMLElement) => void) | undefined;
  readonly onMarkLeave: () => void;
}) {
  switch (entry.kind) {
    case 'item': {
      return (
        <span className="menu-end">
          <InfoMark text={entry.info} onEnter={onMarkEnter} onLeave={onMarkLeave} />
          {entry.checked === true && (
            <span className="menu-check">
              <CheckIcon size={14} />
            </span>
          )}
        </span>
      );
    }
    case 'toggle':
      return (
        <span className="menu-end">
          <InfoMark text={entry.info} onEnter={onMarkEnter} onLeave={onMarkLeave} />
          <span className="menu-switch" data-on={entry.on} aria-hidden="true">
            <span className="menu-switch-thumb" />
          </span>
        </span>
      );
    case 'submenu':
      return (
        <span className="menu-end">
          {entry.value !== undefined && <span className="menu-value">{entry.value}</span>}
          <ChevronRightIcon size={12} />
        </span>
      );
    default: {
      const exhaustive: never = entry;
      return exhaustive;
    }
  }
}

function InfoMark({
  text,
  onEnter,
  onLeave,
}: {
  readonly text: string | undefined;
  readonly onEnter: ((mark: HTMLElement) => void) | undefined;
  readonly onLeave: () => void;
}) {
  if (text === undefined) {
    return undefined;
  }
  return (
    <span className="menu-info" onMouseEnter={(event) => onEnter?.(event.currentTarget)} onMouseLeave={onLeave}>
      <InfoIcon />
      <span className="menu-visually-hidden">{text}</span>
    </span>
  );
}
