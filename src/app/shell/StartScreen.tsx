// The start screen, before a project is open. Kept out of AppShell.tsx on purpose: this is what a cold start paints and
// all it evaluates; the editor loads when a project is chosen (App.tsx, docs/startup.md).
import { useEffect, useState } from 'react';
import { ToastStack } from '../../features/notifications/ToastStack';
import WelcomeScreen from '../../features/welcome/WelcomeScreen';
import { receiveOpenedFolder } from '../../features/welcome/FolderDropHost';
import { DeepLinkHost } from '../../features/deepLink/DeepLinkHost';
import { ConfirmHost } from '../../ui/ConfirmDialog';
import { UpdatePopupHost } from '../../features/update/UpdatePopup';
import { BackgroundPublish } from '../../features/publishing/BackgroundPublish';
import { onAppProgress } from '../../ipc/startScreenBridge';
import Settings from '../settings/LazySettings';
import type { Toasts } from '../state/useToasts';
import { BusyOverlay } from './BusyOverlay';
import { MenuBarSlot } from './MenuBarSlot';
import { SettingsButton } from './SettingsButton';

export function StartScreen({
  toasts,
  openProject,
  prepareProject,
}: {
  readonly toasts: Toasts;
  readonly openProject: (projectPath: string) => void;
  /** A project is about to be opened: fetch what its window is made of. */
  readonly prepareProject: () => void;
}) {
  // What main is busy with for this screen, such as installing a new site's packages.
  const [busy, setBusy] = useState<string | undefined>(undefined);
  useEffect(() => onAppProgress(setBusy), []);
  // The welcome mode floats the title bar over the start screen so the
  // interactive backdrop runs edge to edge, behind the window controls.
  return (
    <>
      <div className="app welcome-mode">
        <div className="titlebar">
          <MenuBarSlot />
          <span className="spacer" />
          <BackgroundPublish />
          <SettingsButton />
        </div>
        <WelcomeScreen onOpen={openProject} onPress={prepareProject} showToast={toasts.showToast} />
        {/* A `webstudio://` link: its confirmation, then the folder's answer, which the start screen routes as a dropped folder's. */}
        <DeepLinkHost route={receiveOpenedFolder} showToast={toasts.showToast} />
        {busy && <BusyOverlay message={busy} />}
        <ToastStack notices={toasts.notices} dismiss={toasts.dismissToast} />
        <ConfirmHost />
        <UpdatePopupHost />
      </div>
      <Settings projectPath={undefined} previewURL={undefined} />
    </>
  );
}
