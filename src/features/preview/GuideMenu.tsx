// The preview toolbar's column-guide button. The menu it opens is GuideMenuPopover.tsx, loaded when it is first opened: its
// rows are the Style panel's own controls, and the button is in every project's toolbar.
import { useCallback, useRef, useState, type ComponentProps } from 'react';
import { GuideIcon } from '../../ui/Icons';
import { lazyPanel } from '../../ui/lazyPanel';
import { useTranslate } from '../../lib/i18n/useTranslate';
import type { GuidePersistence } from './guidePersistence';
import type { GuideMenuPopover as GuideMenuPopoverComponent } from './GuideMenuPopover';
import type { GuideMetrics, GuideSettings, ResolvedGuide } from './guideModel';
import type { GuideUpdate } from './guideSettings';
import './guide.css';

const GuideMenuPopover = lazyPanel<ComponentProps<typeof GuideMenuPopoverComponent>>(() =>
  import('./GuideMenuPopover').then((module) => ({ default: module.GuideMenuPopover })),
);

export interface GuideMenuProps {
  readonly persistence?: GuidePersistence;
  readonly settings: GuideSettings;
  readonly update: GuideUpdate;
  /** What the frame measured; undefined until it reports. */
  readonly metrics: GuideMetrics | undefined;
  readonly guide: ResolvedGuide | undefined;
  /** Canvas mode draws no overlays, so the guide has nowhere to show. */
  readonly available: boolean;
}

export function GuideMenu(props: GuideMenuProps) {
  const translate = useTranslate();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | undefined>(undefined);
  const close = useCallback(() => setAnchor(undefined), []);
  const title = props.available ? translate('preview.guide.tip') : translate('preview.guide.tipUnavailable');
  return (
    <div className="device-btns guide-btns">
      <button
        ref={buttonRef}
        type="button"
        className={props.settings.visible && props.available ? 'on' : ''}
        data-tooltip={title}
        aria-label={translate('preview.guide.label')}
        aria-haspopup="dialog"
        aria-expanded={anchor !== undefined}
        disabled={!props.available}
        onClick={() => setAnchor(anchor === undefined ? (buttonRef.current ?? undefined) : undefined)}
      >
        <GuideIcon size={13} />
      </button>
      {anchor !== undefined ? <GuideMenuPopover {...props} anchor={anchor} onClose={close} /> : undefined}
    </div>
  );
}
