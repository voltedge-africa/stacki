import { useTranslate } from '../../lib/i18n/useTranslate';
import { useDefaultsMenu } from './defaultsMenu';
import { useUnlinkMenu } from './unlinkMenu';
import React, { useMemo, useState } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { MenuShell, MenuShellSubmenu } from '../../ui/Menu';
import { ChevronRightIcon } from '../../ui/Icons';
import { currentDesktopPlatform, shortcutLabel } from '../../lib/shortcutLabel';
import { useShortcutTip } from '../../ui/shortcutTip';
import { wrapShortcutLabel } from '../../editor/wrapShortcuts';

export type ContextAction =
  | 'defaults'
  | 'open'
  | 'canvas'
  | 'add-to-chat'
  | 'unlink'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'delete'
  | 'div'
  | 'a'
  | 'convert-div'
  | 'convert-span';
export interface ContextPosition {
  readonly left: number;
  readonly top: number;
  readonly nodeId: string;
}

interface MenuProps {
  readonly position: ContextPosition;
  readonly component: boolean;
  readonly canOpen: boolean;
  /** "Open in canvas": absent where there is no component canvas (Studio), so the row is left out. */
  readonly openCanvas: 'enabled' | 'disabled' | 'absent';
  readonly canSetDefaults: boolean;
  readonly canWrapBox: boolean;
  readonly canWrapLink: boolean;
  /** Bare text: it has no tag to wrap, so it is offered one instead. */
  readonly plainText: boolean;
  readonly canConvertDiv: boolean;
  readonly canConvertSpan: boolean;
  readonly canPaste: boolean;
  readonly canCut: boolean;
  readonly canCopy: boolean;
  readonly canDuplicate: boolean;
  readonly canDelete: boolean;
  readonly canUnlink: boolean;
  readonly protectedNode: boolean;
  /** "Add to chat": absent where there is no AI panel (Studio), so the row is left out. */
  readonly addToChat: 'enabled' | 'disabled' | 'absent';
  readonly onClose: () => void;
  readonly onAction: (action: ContextAction) => void;
}

// Down and to the right of the pointer, moved only as far as the window needs.
const AT_POINTER = { side: 'bottom', align: 'start', sideOffset: 0, crowded: 'shift' } as const;

export function ContextMenu(props: MenuProps) {
  const defaultsMenu = useDefaultsMenu();
  const translate = useTranslate();
  const { left, top } = props.position;
  const pointer = useMemo(() => ({ getBoundingClientRect: () => new DOMRect(left, top, 0, 0) }), [left, top]);
  const shortcut = (key: string): string => shortcutLabel(key, 'primary', currentDesktopPlatform());
  return (
    <MenuShell
      open
      anchor={undefined}
      placeAt={pointer}
      placement={AT_POINTER}
      // Opening this menu selects the node, and the navigator scrolls to its row.
      // The menu sits at the pointer, not on anything that scrolled, so it stays.
      keepOnScroll
      onClose={props.onClose}
      label={translate('structure.menu.label')}
      className="ctx-menu"
      layerClassName="ctx-layer"
      style={{ width: 220 }}
    >
      {() => (
        <>
          {props.component && <ComponentMenuHeader {...props} />}
          {props.addToChat !== 'absent' && (
            <>
              <MenuItem
                label={translate('workspace.code.addToChat')}
                shortcut={shortcut('L')}
                disabled={props.addToChat === 'disabled'}
                onSelect={() => props.onAction('add-to-chat')}
              />
              <div className="ctx-divider" role="separator" />
            </>
          )}
          {props.plainText ? <ConvertMenu {...props} /> : <WrapMenu {...props} />}
          <div className="ctx-divider" role="separator" />
          <MenuItem label={translate('structure.menu.cut')} disabled={!props.canCut} onSelect={() => props.onAction('cut')} />
          <MenuItem label={translate('structure.menu.copy')} shortcut={shortcut('C')} disabled={!props.canCopy} onSelect={() => props.onAction('copy')} />
          <MenuItem label={translate('structure.menu.paste')} shortcut={shortcut('V')} disabled={!props.canPaste} onSelect={() => props.onAction('paste')} />
          <MenuItem
            label={translate('structure.menu.duplicate')}
            shortcut={shortcut('D')}
            disabled={!props.canDuplicate}
            onSelect={() => props.onAction('duplicate')}
          />
          <MenuItem
            label={translate('structure.menu.delete')}
            shortcut={currentDesktopPlatform() === 'darwin' ? '⌫' : 'Del'}
            disabled={!props.canDelete}
            onSelect={() => props.onAction('delete')}
          />
          {props.component && defaultsMenu === 'offered' && (
            <>
              <div className="ctx-divider" role="separator" />
              <MenuItem label={translate('structure.menu.setDefaults')} disabled={!props.canSetDefaults} onSelect={() => props.onAction('defaults')} />
            </>
          )}
        </>
      )}
    </MenuShell>
  );
}

function ComponentMenuHeader(props: Pick<MenuProps, 'canOpen' | 'openCanvas' | 'canUnlink' | 'onAction'>) {
  const translate = useTranslate();
  const unlink = useUnlinkMenu();
  return (
    <>
      <MenuItem label={translate('structure.menu.openComponent')} disabled={!props.canOpen} onSelect={() => props.onAction('open')} />
      {props.openCanvas !== 'absent' && (
        <MenuItem label={translate('componentCanvas.menu.open')} disabled={props.openCanvas === 'disabled'} onSelect={() => props.onAction('canvas')} />
      )}
      {unlink !== undefined && <MenuItem label={unlink.label} disabled={!props.canUnlink} onSelect={() => props.onAction('unlink')} />}
      <div className="ctx-divider" role="separator" />
    </>
  );
}

function MenuItem({
  label,
  shortcut,
  disabled = false,
  title,
  onSelect,
}: {
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onSelect?: () => void;
}) {
  // The chord is told in a tooltip after a rest, never printed in the row.
  const { props, tip } = useShortcutTip(label, shortcut);
  return (
    <>
      {disabled ? (
        // Outside Base UI's list, so the arrow keys pass over it.
        <button type="button" role="menuitem" className="ctx-menu-item" disabled aria-disabled data-tooltip={title} {...props}>
          <span>{label}</span>
        </button>
      ) : (
        <BaseMenu.Item
          nativeButton
          render={<button type="button" />}
          label={label}
          closeOnClick={false}
          className="ctx-menu-item"
          data-tooltip={title}
          onClick={onSelect}
          {...props}
        >
          <span>{label}</span>
        </BaseMenu.Item>
      )}
      {tip}
    </>
  );
}

function WrapMenu(props: MenuProps) {
  const translate = useTranslate();
  // ⌘⌥G and ⌘⌥A, the keys that do the same from the canvas or the Navigator (src/editor/wrapShortcuts.ts).
  const platform = currentDesktopPlatform();
  return (
    <Submenu label={translate('structure.menu.wrapIn')} disabled={!props.canWrapBox && !props.canWrapLink}>
      <MenuItem label="div" shortcut={wrapShortcutLabel('div', platform)} disabled={!props.canWrapBox} onSelect={() => props.onAction('div')} />
      <MenuItem label="<a>" shortcut={wrapShortcutLabel('a', platform)} disabled={!props.canWrapLink} onSelect={() => props.onAction('a')} />
    </Submenu>
  );
}

function ConvertMenu(props: MenuProps) {
  const translate = useTranslate();
  return (
    <Submenu label={translate('structure.menu.convertTo')} disabled={!props.canConvertDiv && !props.canConvertSpan}>
      <MenuItem label="div" disabled={!props.canConvertDiv} onSelect={() => props.onAction('convert-div')} />
      <MenuItem label="span" disabled={!props.canConvertSpan} onSelect={() => props.onAction('convert-span')} />
    </Submenu>
  );
}

function Submenu({ label, disabled, children }: { readonly label: string; readonly disabled: boolean; readonly children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const row = (
    <>
      <span>{label}</span>
      <ChevronRightIcon size={12} />
    </>
  );
  if (disabled) {
    return (
      <button type="button" role="menuitem" className="ctx-menu-item" disabled aria-haspopup="menu" aria-expanded={false}>
        {row}
      </button>
    );
  }
  return (
    <MenuShellSubmenu
      open={open}
      onState={(focusInto) => setOpen(focusInto !== undefined)}
      label={label}
      className="ctx-menu ctx-submenu"
      layerClassName="ctx-layer"
      trigger={(attach) => (
        <BaseMenu.SubmenuTrigger ref={attach} nativeButton render={<button type="button" />} label={label} className="ctx-menu-item">
          {row}
        </BaseMenu.SubmenuTrigger>
      )}
    >
      {() => children}
    </MenuShellSubmenu>
  );
}
