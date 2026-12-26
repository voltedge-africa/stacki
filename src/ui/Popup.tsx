import { forwardRef, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ForwardedRef, ReactNode, RefObject, RefCallback, HTMLAttributes } from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { POPUP_MOTION_MS, usePopupLifecycle, type PopupPhase } from './popupLifecycle';
import { usePopupDismiss, popupIsTop, DISMISSED_BY_ATTRIBUTE, POPUP_BOX_ATTRIBUTE, POPUP_STANDING_ATTRIBUTE } from './popupDismiss';
import './popup.css';
import { PopupScopeContext, usePopupScope } from './popupScope';
import { popupLayer } from './popupLayer';
import { registerOpenLayer } from './menuLayer';

export interface PopupActions {
  readonly close: () => void;
  readonly finish: (action: () => void) => void;
}
export interface PopupProps extends Pick<
  HTMLAttributes<HTMLDivElement>,
  'onKeyDownCapture' | 'aria-activedescendant' | 'onKeyDown' | 'onMouseDown' | 'onPointerDown' | 'onMouseEnter' | 'onMouseLeave' | 'tabIndex' | 'id'
> {
  readonly mode?: 'modal' | 'popover';
  readonly portal?: boolean;
  readonly open?: boolean;
  readonly onClose: () => void;
  readonly onEscape?: () => void;
  readonly dismissible?: boolean;
  // A popover closes when anything scrolls, because it usually sits on what moved.
  // Set for one placed at the pointer, which a scroll elsewhere leaves where it is.
  readonly keepOnScroll?: boolean;
  readonly anchor?: HTMLElement | undefined;
  // A press inside this element is not an outside press: the popup stays open and the click
  // goes through, so a control beside the anchor (a split button's main half) acts at once.
  readonly within?: HTMLElement | undefined;
  readonly className?: string;
  readonly style?: CSSProperties | undefined;
  readonly role?: 'dialog' | 'alertdialog' | 'menu' | 'listbox' | 'tooltip';
  readonly label?: string | undefined;
  readonly labelledBy?: string | undefined;
  readonly children: ReactNode | ((actions: PopupActions) => ReactNode);
}

// All interactive popup surfaces share presence, focus, motion and dismissal.
// Keep controlled popups mounted with open=false so programmatic exits animate too.
const Popup = forwardRef<HTMLDivElement, PopupProps>(function Popup(props, forwardedRef) {
  return props.mode === 'popover' ? <PopoverPopup {...props} ref={forwardedRef} /> : <ModalPopup {...props} ref={forwardedRef} />;
});
export default Popup;

type Lifecycle = ReturnType<typeof usePopupLifecycle>;

/**
 * A dialog, drawn by Base UI's onto the browser's own `<dialog>`: `showModal` puts it above everything on the page whatever
 * its z-index, and makes the rest of the page inert, so Base UI is asked for neither. As with a popover, only the app's
 * rules close it.
 */
const ModalPopup = forwardRef<HTMLDivElement, PopupProps>(function ModalPopup(props, forwardedRef) {
  const lifecycle = usePopupLifecycle({ open: props.open ?? true }, props.onClose);
  const active = lifecycle.phase !== 'closed';
  const container = useOpenedContainer('modal', { active });
  if (!active || container === undefined) {
    return undefined;
  }
  return (
    <BaseDialog.Root open modal={false} disablePointerDismissal onOpenChange={(_open, details) => refuseChange(details)}>
      <BaseDialog.Portal container={container} {...BOX}>
        <DrawnModal {...props} ref={forwardedRef} lifecycle={lifecycle} />
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
});

// Inside the portal, so that it mounts with the dialog's content: the dialog is open by the time an effect of that content
// runs, and the focus such an effect gives a button stays there.
const DrawnModal = forwardRef<HTMLDivElement, PopupProps & { readonly lifecycle: Lifecycle }>(function DrawnModal(props, forwardedRef) {
  const { lifecycle } = props;
  const surface = useRef<Parameters<RefCallback<HTMLDivElement>>[0]>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const scope = usePopupScope(surface, { active: true, anchor: props.anchor, role: props.role });
  usePopupFocus(dialog, surface, { active: true, mode: 'modal', anchor: props.anchor });
  // A popup on its way out no longer owns presses: the click that comes during its exit
  // motion (Escape, then straight to another control) belongs to what it lands on.
  const dismissing = lifecycle.phase === 'opening' || lifecycle.phase === 'open';
  usePopupDismiss(surface, { ...props, active: dismissing, mode: 'modal' }, lifecycle);
  useStackAboveAnchor(surface, { active: true, anchor: props.anchor });
  const content = typeof props.children === 'function' ? props.children(lifecycle) : props.children;
  return (
    <BaseDialog.Popup
      render={
        <dialog
          ref={dialog}
          onCancel={(event) => {
            event.preventDefault();
            if (props.dismissible !== false && popupIsTop(surface.current)) {
              lifecycle.finish(props.onEscape ?? props.onClose);
            }
          }}
        />
      }
      className="popup-dialog"
      data-popup="modal"
      data-popup-phase={lifecycle.phase}
      style={popupMotionStyle()}
      role={props.role ?? 'dialog'}
      tabIndex={undefined}
      aria-label={props.label}
      aria-labelledby={props.labelledBy}
      initialFocus={false}
      finalFocus={false}
    >
      <div
        ref={(element) => {
          // Measurement callers and the popup share one node.
          surface.current = element;
          assignPopupRef(forwardedRef, element);
        }}
        {...surfaceProps(props, lifecycle.phase)}
      >
        <PopupScopeContext.Provider value={scope}>{content}</PopupScopeContext.Provider>
      </div>
    </BaseDialog.Popup>
  );
});

// Base UI asks to close; the app's own listeners, on the document, answer instead, and hear Escape after it.
function refuseChange(details: { readonly cancel: () => void; readonly allowPropagation: () => void }): void {
  details.cancel();
  details.allowPropagation();
}

// The boxes Base UI draws around a popup. They lay nothing out, so each popup's own CSS places it, from its own parent.
const BOX = { [POPUP_BOX_ATTRIBUTE]: '', style: { display: 'contents' } } as const;

/**
 * A popover, drawn by Base UI's. As in MenuShell (Menu.tsx) Base UI never closes it: its request is refused and the app's
 * popover rules (usePopoverLayer) answer. Placement stays with the caller, whose styles already hold it. Base UI draws the
 * element a commit after this component mounts, so a caller that measures it keeps it in `useSurface`, not in `useRef`.
 */
const PopoverPopup = forwardRef<HTMLDivElement, PopupProps>(function PopoverPopup(props, forwardedRef) {
  const lifecycle = usePopupLifecycle({ open: props.open ?? true }, props.onClose);
  const [surface, setSurface] = useSurface();
  const [slot, setSlot] = useSurface();
  const attach = useCallback<RefCallback<HTMLDivElement>>(
    (element) => {
      setSurface(element);
      assignPopupRef(forwardedRef, element);
    },
    [forwardedRef, setSurface],
  );
  const layer = usePopoverLayer(surface, {
    phase: lifecycle.phase,
    actions: lifecycle,
    role: props.role,
    anchor: props.anchor,
    within: props.within,
    keepOnScroll: props.keepOnScroll === true,
    dismissible: props.dismissible !== false,
    onEscape: props.onEscape,
    positioner: surface,
  });
  if (lifecycle.phase === 'closed') {
    return undefined;
  }
  const inline = props.portal === false;
  const container = inline ? (slot.current ?? undefined) : layer.container;
  const content = typeof props.children === 'function' ? props.children(lifecycle) : props.children;
  return (
    <>
      {inline && <div ref={setSlot} {...BOX} />}
      {container !== undefined && (
        <BasePopover.Root open modal={false} onOpenChange={(_open, details) => refuseChange(details)}>
          <BasePopover.Portal container={container} {...BOX}>
            <BasePopover.Positioner {...BOX}>
              <BasePopover.Popup
                ref={attach}
                {...surfaceProps(props, lifecycle.phase)}
                data-popup="popover"
                {...(props.dismissible === false ? { [POPUP_STANDING_ATTRIBUTE]: '' } : {})}
                // Given even when undefined: a popover with no role of its own is not the dialog Base UI would call it.
                role={props.role}
                aria-label={props.label}
                aria-labelledby={props.labelledBy}
                initialFocus={false}
                finalFocus={false}
              >
                <PopupScopeContext.Provider value={layer.scope}>{content}</PopupScopeContext.Provider>
              </BasePopover.Popup>
            </BasePopover.Positioner>
          </BasePopover.Portal>
        </BasePopover.Root>
      )}
    </>
  );
});

// What the surface of a dialog and of a popover have in common.
function surfaceProps(props: PopupProps, phase: PopupPhase) {
  return {
    ...(props.id === undefined ? {} : { id: props.id }), // An undefined id would remove the one Base UI gives.
    className: `popup-surface ${props.className ?? ''}`,
    style: { ...props.style, ...popupMotionStyle() },
    tabIndex: props.tabIndex,
    onKeyDown: props.onKeyDown,
    onKeyDownCapture: props.onKeyDownCapture,
    'aria-activedescendant': props['aria-activedescendant'],
    onMouseDown: props.onMouseDown,
    onPointerDown: props.onPointerDown,
    onMouseEnter: props.onMouseEnter,
    onMouseLeave: props.onMouseLeave,
    'data-popup-phase': phase,
  };
}

/**
 * A popup's surface as a ref object that is a new one when its element is. Base UI draws the element a commit after the popup
 * opens, so an effect that reads the surface must run again when it is there: name the object in the effect's dependencies.
 * The last value is a ref object that never changes, for a frame or timer that may start before the element is drawn.
 */
export function useSurface(): readonly [RefObject<HTMLDivElement>, RefCallback<HTMLDivElement>, RefObject<HTMLDivElement>] {
  const [element, setElement] = useState<HTMLDivElement | undefined>(undefined);
  // eslint-disable-next-line webstudio/no-null -- React's ref objects hold null while there is no element.
  const surface = useMemo<RefObject<HTMLDivElement>>(() => ({ current: element ?? null }), [element]);
  const latest = useRef<Parameters<RefCallback<HTMLDivElement>>[0]>(null);
  const attach = useCallback<RefCallback<HTMLDivElement>>((next) => {
    latest.current = next;
    setElement(next ?? undefined);
  }, []);
  return [surface, attach, latest];
}

/**
 * The layer rules of a popover, for a surface Base UI draws (PopoverPopup above, MenuShell in Menu.tsx): who owns a press,
 * what closes it, where focus goes back to, what it stacks above and where it is drawn. One set of rules, so a menu and a
 * popover nest in each other whichever of the two draws them. `surface` changes identity when its element does.
 */
export function usePopoverLayer(
  surface: RefObject<HTMLDivElement>,
  layer: {
    readonly phase: PopupPhase;
    readonly actions: PopupActions;
    readonly role: PopupProps['role'];
    readonly anchor: HTMLElement | undefined;
    readonly within: HTMLElement | undefined;
    readonly keepOnScroll: boolean;
    readonly dismissible: boolean;
    readonly onEscape: PopupProps['onEscape'] | undefined;
    /** The positioned element, whose z-index places the popover among the app's layers. */
    readonly positioner: RefObject<HTMLDivElement>;
  },
) {
  const { phase, anchor, within, role } = layer;
  const drawn = surface.current !== null;
  const active = drawn && phase !== 'closed';
  const dismissing = drawn && (phase === 'opening' || phase === 'open');
  const noDialog = useRef<HTMLDialogElement>(null);
  const scope = usePopupScope(surface, { active, anchor, role });
  usePopupFocus(noDialog, surface, { active, mode: 'popover', anchor });
  usePopupDismiss(
    surface,
    {
      active: dismissing,
      mode: 'popover',
      anchor,
      within,
      keepOnScroll: layer.keepOnScroll,
      dismissible: layer.dismissible,
      ...(layer.onEscape === undefined ? {} : { onEscape: layer.onEscape }),
    },
    layer.actions,
  );
  useStackAboveAnchor(layer.positioner, { active, anchor });
  useOpenLayer(surface, { active: dismissing && layer.dismissible, role });
  const container = useOpenedContainer('popover', { active: phase !== 'closed' });
  return { scope, container };
}

// An open popover is a layer no tooltip may cover (menuLayer.ts): a menu or listbox, whose items' tips go beside it, or
// any other popover. A modal dialog is not one: it owns the window, and its own tips are drawn inside it. A tooltip is
// never one, or it would hide itself; nor is a standing popover (dismissible={false}), a window beside the editor that
// stays open while the person works elsewhere.
function useOpenLayer(surface: RefObject<HTMLDivElement>, layer: { readonly active: boolean; readonly role: PopupProps['role'] }): void {
  const { active, role } = layer;
  useLayoutEffect(() => {
    const element = surface.current;
    if (!active || role === 'tooltip' || element === null) {
      return undefined;
    }
    return registerOpenLayer(element, role === 'menu' || role === 'listbox' ? 'menu' : 'popover');
  }, [surface, active, role]);
}

/**
 * Where the popup is drawn, chosen when it opens and kept while it is open. Why: the choice depends on which modal is
 * open, and a popover that rendered again while an unrelated modal was open (the pin list re-rendering under the
 * confirm dialog its delete asked) moved into that modal and went with it when the modal closed, its owner still
 * thinking it open, so its button took two clicks to open it again. A container that left the document is chosen again.
 */
function useOpenedContainer(mode: 'modal' | 'popover', { active }: { readonly active: boolean }): HTMLElement | undefined {
  const chosen = useRef<HTMLElement | undefined>(undefined);
  if (!active) {
    chosen.current = undefined; // Closed: nothing is drawn, and the next opening chooses again.
    return undefined;
  }
  const held = chosen.current;
  if (held !== undefined && held.isConnected) {
    return held;
  }
  const container = popupContainer(mode);
  chosen.current = container;
  return container;
}

// The most ancestors a popup's anchor is searched through for the layer it sits in.
const ANCHOR_DEPTH_MAX = 64;

/**
 * A popover drawn above whatever it was opened from. Its stylesheet gives it a
 * place among the app's layers (a menu at 400, a row's pop-up at 390), but one
 * opened from inside a higher layer (the attribute editor, at 450) would land
 * beneath the panel it came from. So the popup reads the highest layer its
 * anchor sits in and, only when that is at or above its own, steps one above
 * it: popups stack by who opened whom, with no number written for the pair.
 */
function useStackAboveAnchor(
  surface: RefObject<HTMLDivElement>,
  { active, anchor }: { readonly active: boolean; readonly anchor: HTMLElement | undefined },
): void {
  useLayoutEffect(() => {
    const element = surface.current ?? undefined;
    if (!active || element === undefined || anchor === undefined) {
      return;
    }
    const owner = anchorLayer(anchor);
    const own = layerOf(element);
    if (owner !== undefined && (own === undefined || owner >= own)) {
      element.style.zIndex = String(owner + 1);
    }
  }, [active, anchor, surface]);
}

// The highest z-index among the positioned elements `anchor` sits in.
function anchorLayer(anchor: HTMLElement): number | undefined {
  let highest: number | undefined;
  let element: HTMLElement | undefined = anchor;
  for (let depth = 0; element !== undefined && depth < ANCHOR_DEPTH_MAX; depth += 1) {
    const layer = layerOf(element);
    if (layer !== undefined && (highest === undefined || layer > highest)) {
      highest = layer;
    }
    element = element.parentElement ?? undefined;
  }
  return highest;
}

function layerOf(element: HTMLElement): number | undefined {
  // Read through the element's own window: a popup can render in a frame's document.
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style === undefined || style.position === 'static') {
    return undefined;
  }
  const value = Number.parseInt(style.zIndex, 10);
  return Number.isFinite(value) ? value : undefined;
}

function assignPopupRef(ref: ForwardedRef<HTMLDivElement>, element: Parameters<RefCallback<HTMLDivElement>>[0]): void {
  if (typeof ref === 'function') {
    ref(element);
  } else if (ref) {
    ref.current = element;
  }
}

function popupContainer(mode: 'modal' | 'popover'): HTMLElement {
  if (mode === 'popover') {
    // A menu opened from a modal must stay inside its native top layer and focus scope.
    const modals = document.querySelectorAll<HTMLDialogElement>('dialog[data-popup][open]');
    const modal = modals.item(modals.length - 1);
    if (modal) {
      return modal;
    }
  }
  return popupLayer();
}

function usePopupFocus(
  dialog: RefObject<HTMLDialogElement>,
  surface: RefObject<HTMLDivElement>,
  {
    active,
    mode,
    anchor,
  }: {
    readonly active: boolean;
    readonly mode: 'modal' | 'popover';
    readonly anchor: HTMLElement | undefined;
  },
): void {
  useLayoutEffect(() => {
    if (!active) {
      return undefined;
    }
    const previousFocus = document.activeElement;
    const element = dialog.current;
    const content = surface.current;
    if (mode === 'modal') {
      element?.showModal();
      firstFocusOnControl(content ?? undefined);
    }
    return () => {
      const focused = document.activeElement;
      // Unanchored editors own their focus; restoring their input can reopen them on blur.
      // Not after a press elsewhere or the page moving (popupDismiss.ts): that left focus where the person put it.
      const pressed = content?.getAttribute(DISMISSED_BY_ATTRIBUTE) !== null && content?.getAttribute(DISMISSED_BY_ATTRIBUTE) !== undefined;
      const restore = mode === 'modal' || (!pressed && anchor !== undefined && (focused === document.body || content?.contains(focused)));
      const target = anchor ?? previousFocus;
      element?.close();
      if (restore && target instanceof window.HTMLElement && target.isConnected) {
        target.focus();
      }
    };
  }, [active, anchor, dialog, mode, surface]);
}

/** What a modal's first focus must never land on: a help "?", a button that is only an icon, a set label's menu. */
// A heading made focusable only for scripts (`tabindex="-1"`) counts too: showModal picks it, and its tip would open.
// `data-no-first-focus` marks the rest: a chip, a chip's or a row's remove button, whose ring would open the dialog
// looking as if something were about to be removed.
const NEVER_FIRST_FOCUS = '.prop-tip-icon, .prop-expr-toggle, .settings-icon-action, .prop-label, [data-no-first-focus], [tabindex="-1"]';
/** The real controls a modal's first focus goes to instead, in document order. */
const FIRST_CONTROL =
  'input:not([type=hidden]):not(:disabled), textarea:not(:disabled), [role="switch"]:not(:disabled), .dd-trigger:not(:disabled), button:not(:disabled):not(.prop-expr-toggle):not(.settings-icon-action)';

/**
 * `showModal` focuses the dialog's first focusable element, which in a settings dialog is often the "?" after the first
 * label, so its tip would open with the dialog. Focus moves to the first real control instead (or the dialog itself).
 */
function firstFocusOnControl(content: HTMLElement | undefined): void {
  const focused = document.activeElement;
  // The window's own constructor, as the cleanup above reads it: the renderer suites' jsdom defines no global HTMLElement.
  if (content === undefined || !(focused instanceof window.HTMLElement) || !content.contains(focused)) {
    return;
  }
  // Within the content: Base UI gives the dialog itself a `tabindex` of -1, which would count for everything in it.
  const skipped = (element: HTMLElement): boolean => {
    const marked = element.closest(NEVER_FIRST_FOCUS);
    return marked !== null && content.contains(marked);
  };
  if (!skipped(focused)) {
    return;
  }
  const first = [...content.querySelectorAll<HTMLElement>(FIRST_CONTROL)].find((each) => !skipped(each));
  if (first === undefined) {
    focused.blur();
  } else {
    first.focus({ preventScroll: true });
  }
}

export function popupMotionStyle(): CSSProperties & { readonly '--popup-duration': string } {
  return { '--popup-duration': `${POPUP_MOTION_MS}ms` };
}
