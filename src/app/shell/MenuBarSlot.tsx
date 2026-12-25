// The place of the menu bar in the title bar of both screens. The bar is drawn only by a page with no native menu
// (a browser's tab, the desktop shell), and its code is fetched once the page has been drawn: the first frame does not
// wait for a menu nobody has opened yet.
import { useEffect, useState, type ComponentType } from 'react';
import { clientKind } from '../../lib/clientPlatform';
import { importWithMessages } from '../../lib/i18n/desktopCatalogs';

let loaded: ComponentType | undefined;

export function MenuBarSlot() {
  const [Bar, setBar] = useState<ComponentType | undefined>(() => loaded);
  const wanted = clientKind() !== 'electron';
  useEffect(() => {
    if (!wanted || Bar !== undefined) {
      return;
    }
    importWithMessages(() => import('../../features/menuBar/MenuBar')).then(
      (module) => {
        loaded = module.MenuBar;
        setBar(() => module.MenuBar);
      },
      (error: unknown) => console.error('[menu] the menu bar could not be loaded; its keys work without it:', error),
    );
  }, [wanted, Bar]);
  return Bar === undefined ? undefined : <Bar />;
}
