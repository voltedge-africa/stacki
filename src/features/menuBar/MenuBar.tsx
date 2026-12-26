// The application menu, drawn in the page: File, Edit, View and Window at the start of the title bar, from the same
// list Electron's native menu is built from (shared/ipc/menuCommands.ts). Shown wherever there is no native menu: a
// browser's tab, and the desktop shell, whose webview has none on Linux.
//
// It behaves as a menu bar does: with one menu open, pointing at another opens that one, and Left and Right step
// between them. Where the title bar is short of room it is one button that holds the four.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { applicationMenus, type MenuEntryModel, type MenuKey, type MenuModel } from '../../../shared/ipc/menuCommands';
import { tabKey } from '../../../shared/ipc/menuKeys';
import { clientKind, clientPlatform } from '../../lib/clientPlatform';
import type { Translator } from '../../lib/i18n/localeContext';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { NavigatorIcon } from '../../ui/Icons';
import Menu, { type MenuEntry } from '../../ui/Menu';
import { menuAvailability, type MenuSurroundings } from './menuAvailability';
import { runMenuCommand, type PageMenuCommand } from './runMenuCommand';
import './menuBar.css';

/** Below this the title bar has no room for the four names beside the address bar. */
const COMPACT = '(max-width: 1180px)';

export function MenuBar() {
  const translate = useTranslate();
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [anchors, setAnchors] = useState<Readonly<Record<string, HTMLElement>>>({});
  const compact = useMediaQuery(COMPACT);
  // Where the person was before they went to the menu: what Undo, Cut and Paste mean.
  const field = useRef<HTMLElement | undefined>(undefined);
  const surroundings = useMemo<MenuSurroundings>(() => ({ client: clientKind() === 'shell' ? 'shell' : 'tab', platform: clientPlatform() }), []);
  const menus = useMemo(() => applicationMenus({ isMac: surroundings.platform === 'darwin', isDev: false }), [surroundings]);
  const run = useCallback((command: PageMenuCommand) => runMenuCommand(command, field.current, translate), [translate]);

  const nameOf = (menu: MenuModel): string => (menu.label === undefined ? 'Webstudio' : translate(menu.label)); // i18n-ignore: the product's name.
  const entriesOf = (menu: MenuModel): readonly MenuEntry[] => menuEntries(menu, { surroundings, translate, run });
  const shown = compact
    ? [
        {
          id: 'all',
          label: translate('host.menu.bar'),
          entries: menus.map((menu): MenuEntry => ({ kind: 'submenu', id: menu.id, label: nameOf(menu), entries: entriesOf(menu) })),
        },
      ]
    : menus.map((menu) => ({ id: menu.id, label: nameOf(menu), entries: entriesOf(menu) }));

  const step = (event: KeyboardEvent): void => {
    if (open === undefined || compact || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.defaultPrevented) {
      return;
    }
    const forward = (event.key === 'ArrowRight') === (getComputedStyle(event.currentTarget).direction !== 'rtl');
    const index = shown.findIndex((menu) => menu.id === open);
    const next = shown[(index + (forward ? 1 : shown.length - 1)) % shown.length];
    if (next !== undefined) {
      event.preventDefault();
      setOpen(next.id);
    }
  };

  return (
    // The menus are portals, whose events come up through this tree: Left and Right pressed on a row are heard here.
    <div className="menu-bar" role="menubar" aria-label={translate('host.menu.bar')} onKeyDown={step}>
      {shown.map((menu) => (
        <button
          key={menu.id}
          ref={(element) => {
            if (element !== null && anchors[menu.id] !== element) {
              setAnchors((current) => ({ ...current, [menu.id]: element }));
            }
          }}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open === menu.id}
          aria-label={compact ? menu.label : undefined}
          className={compact ? 'titlebar-btn menu-bar-compact' : 'menu-bar-item'}
          onPointerDown={(event) => {
            // The press leaves the focus where it is, so the field the person was in is still the one the menu acts on.
            event.preventDefault();
            if (open === undefined) {
              field.current = focusedElement();
            }
            setOpen((current) => (current === menu.id ? undefined : menu.id));
          }}
          onPointerEnter={() => setOpen((current) => (current === undefined ? undefined : menu.id))}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(menu.id);
            }
          }}
        >
          {compact ? <NavigatorIcon size={15} /> : menu.label}
        </button>
      ))}
      {shown.map((menu) => (
        <Menu key={menu.id} open={open === menu.id} anchor={anchors[menu.id]} entries={menu.entries} label={menu.label} onClose={() => setOpen(undefined)} />
      ))}
    </div>
  );
}

/** One menu's rows. A command the page's surroundings keep is shown with the key that does it there, and cannot be chosen. */
export function menuEntries(
  menu: MenuModel,
  context: { readonly surroundings: MenuSurroundings; readonly translate: Translator; readonly run: (command: PageMenuCommand) => void },
): readonly MenuEntry[] {
  const { surroundings, translate, run } = context;
  const rows = menu.entries.map((entry, index) => menuRow(entry, index, context));
  if (menu.id !== 'file') {
    return rows;
  }
  // In the desktop window: the same Webstudio in a browser, for what the system's webview cannot do. In a browser's tab:
  // the way to take the session back from every browser, since it outlives the server's restarts.
  const own: MenuEntry =
    surroundings.client === 'shell'
      ? { kind: 'item', id: 'openInBrowser', label: translate('host.menu.openInBrowser'), onSelect: () => run('openInBrowser') }
      : { kind: 'item', id: 'signOut', label: translate('host.menu.signOut'), onSelect: () => run('signOut') };
  const beforeEnd = rows.length - 2;
  return [...rows.slice(0, beforeEnd), own, ...rows.slice(beforeEnd)];
}

function menuRow(entry: MenuEntryModel, index: number, context: Parameters<typeof menuEntries>[1]): MenuEntry {
  if (entry.kind === 'separator') {
    return { kind: 'divider', id: `divider-${String(index)}` };
  }
  const { surroundings, translate, run } = context;
  const { command } = entry;
  const available = menuAvailability(command, surroundings);
  const own = surroundings.client === 'tab' ? tabKey(command, surroundings.platform) : undefined;
  const key = own === 'kept-by-the-browser' ? undefined : (own ?? entry.key);
  const note = noteOf(available, translate) ?? (own === 'kept-by-the-browser' ? translate('host.menu.keyKept') : undefined);
  return {
    kind: 'item',
    id: command,
    label: translate(entry.label),
    ...(note === undefined ? {} : { description: note }),
    ...(key === undefined ? {} : { shortcut: keyLabel(key, surroundings.platform) }),
    ...(available.kind === 'runs' ? {} : { disabled: true }),
    onSelect: () => run(command),
  };
}

function noteOf(available: ReturnType<typeof menuAvailability>, translate: Translator): string | undefined {
  switch (available.kind) {
    case 'runs':
      return undefined;
    case 'browser':
      return available.key === undefined ? translate('host.menu.browserDoes') : translate('host.menu.browserKey', { key: available.key });
    case 'not-in-window':
      return translate('host.menu.notInWindow');
    case 'system':
      return available.key === undefined ? translate('host.menu.systemDoes') : translate('host.menu.systemKey', { key: available.key });
    default: {
      const exhaustive: never = available;
      return exhaustive;
    }
  }
}

/** A key as the person's system writes it: `⇧⌘Z` on a Mac, `Ctrl+Shift+Z` elsewhere. */
export function keyLabel({ key, shift, alt }: MenuKey, platform: string): string {
  return platform === 'darwin'
    ? `${alt === true ? '⌥' : ''}${shift === true ? '⇧' : ''}⌘${key}`
    : `Ctrl+${alt === true ? 'Alt+' : ''}${shift === true ? 'Shift+' : ''}${key}`;
}

function focusedElement(): HTMLElement | undefined {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== document.body ? focused : undefined;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const change = (): void => setMatches(list.matches);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, [query]);
  return matches;
}
