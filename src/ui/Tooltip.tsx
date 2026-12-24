import { useCallback, useId, useState, type RefCallback } from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { tooltipHost } from './delayedTooltip';
import type { PopupPhase } from './popupLifecycle';
import { popupMotionStyle } from './Popup';
import './popup.css';

// The tip's gap to its text, and the room it keeps to the window's edge.
const TIP_GAP_PX = 8;

/**
 * Text whose full version shows on hover, drawn by Base UI's tooltip: it waits for the pointer, places the tip and keeps it
 * through its exit. Only the pointer opens and closes it; a press or Escape is for what the text sits in.
 */
export default function Tooltip({ text, className }: { readonly text: string; readonly className?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLElement | undefined>(undefined);
  const attachTrigger = useCallback<RefCallback<HTMLElement>>((element) => setTrigger(element ?? undefined), []);
  return (
    <BaseTooltip.Root
      open={open}
      disableHoverablePopup
      onOpenChange={(next, details) => {
        if (details.reason === 'trigger-hover') {
          setOpen(next);
        } else {
          details.cancel();
          details.allowPropagation();
        }
      }}
    >
      <BaseTooltip.Trigger
        ref={attachTrigger}
        render={<span />}
        delay={0}
        closeDelay={0}
        closeOnClick={false}
        className={className}
        aria-describedby={open ? id : undefined}
        // An empty tip blanks any `data-tooltip` an ancestor carries, so GlobalTooltip never draws a second tip over this one.
        data-tooltip=""
      >
        {text}
      </BaseTooltip.Trigger>
      {trigger !== undefined && (
        <BaseTooltip.Portal container={tooltipHost(trigger)}>
          <BaseTooltip.Positioner
            className="popup-tooltip-layer"
            positionMethod="fixed"
            side="bottom"
            align="start"
            sideOffset={TIP_GAP_PX}
            collisionPadding={TIP_GAP_PX}
            collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          >
            <BaseTooltip.Popup
              id={id}
              role="tooltip"
              style={popupMotionStyle()}
              render={(props, state) => (
                <div {...props} className="popup-surface popup-tooltip" data-popup="popover" data-popup-phase={phaseOf(state.transitionStatus)} />
              )}
            >
              {text}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      )}
    </BaseTooltip.Root>
  );
}

// Base UI's name for where the tip is in its motion, as popup.css names it.
function phaseOf(status: BaseTooltip.Popup.State['transitionStatus']): PopupPhase {
  switch (status) {
    case 'starting':
      return 'opening';
    case 'ending':
      return 'closing';
    case 'idle':
    case undefined:
      return 'open';
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}
