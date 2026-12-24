import { GearIcon } from '../../ui/Icons';
import { currentDesktopPlatform, shortcutLabel } from '../../lib/shortcutLabel';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { openAppSettings } from '../settings/LazySettings';

// Settings, where the platform has no menu bar to hold File > Settings…: Windows
// draws its own title bar (no menu bar), and Linux may hide it. On macOS the menu
// bar is always there, so the button would only repeat it. In the title bar of the
// start screen and of the editor shell.
export function SettingsButton() {
  const translate = useTranslate();
  const platform = currentDesktopPlatform();
  if (platform === 'darwin') {
    return undefined;
  }
  return (
    <button
      className="titlebar-btn"
      data-tooltip={translate('rail.withShortcut', { label: translate('rail.settings'), shortcut: shortcutLabel(',', 'primary', platform) })}
      aria-label={translate('rail.settings')}
      onClick={() => openAppSettings()}
    >
      <GearIcon size={14} />
    </button>
  );
}
