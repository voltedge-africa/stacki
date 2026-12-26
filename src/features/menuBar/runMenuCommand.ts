// Carrying out a command of the menu bar in the page. What the interface already does on the native menu's events is
// raised as the same event; what belongs to the window or the program is asked of the server (host:command); what the
// browser does for a page (full screen, cutting, selecting) is done here.
import type { HostCommand } from '../../../shared/ipc/hostAsks';
import { parsedPayload } from '../../ipc/payloads';
import type { MenuCommand } from '../../../shared/ipc/menuCommands';
import { PAGE_ROUTES } from '../../../shared/ipc/wireProtocol';
import { boolean, record, text } from '../../../shared/core/boundary';
import { clientKind } from '../../lib/clientPlatform';
import { failureText } from '../../lib/failureText';
import type { Translator } from '../../lib/i18n/localeContext';
import { raiseMenuCommand } from '../../lib/menuRaise';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { reportErrorToast } from '../../ui/errorNotices';
import { askPerson } from '../../ui/hostQuestions';

/** Asks the server for a window or program command; false when nothing around it can. */
async function runHostCommand(command: HostCommand): Promise<boolean> {
  const reply = record(await window.avb.runHostCommand(await parsedPayload('host:command', { command })));
  return boolean(reply['done']);
}

/** What the menu bar adds to the application menu's own commands: each is for one kind of page only (MenuBar.tsx). */
export type PageMenuCommand = MenuCommand | 'openInBrowser' | 'signOut';

/** Runs `command` with `field`, where the person was before they opened the menu, focused again. */
export function runMenuCommand(command: PageMenuCommand, field: HTMLElement | undefined, translate: Translator): void {
  // The editing commands act on the focused field, which the menu took the focus from.
  field?.focus({ preventScroll: true });
  carryOut(command, translate).catch((error: unknown) => reportErrorToast(failureText(error)));
}

async function carryOut(command: PageMenuCommand, translate: Translator): Promise<void> {
  switch (command) {
    case 'settings':
    case 'openProject':
    case 'closeProject':
    case 'undo':
    case 'redo':
    case 'copy':
    case 'paste':
    case 'copySelection':
    case 'insert':
    case 'restartPreview':
      raiseMenuCommand(command);
      return;
    // Clearing the browser's cache first is the browser's to do; Webstudio's preview servers send nothing a refresh would find stale.
    case 'refreshSite':
    case 'hardRefreshSite':
      raiseMenuCommand('refreshPreview');
      return;
    case 'cut':
    case 'selectAll':
      // The only way a page reaches the focused field's own editing; browsers keep it for exactly this.
      document.execCommand(command);
      return;
    case 'reloadWebstudio':
      window.location.reload();
      return;
    case 'toggleFullScreen':
      await toggleFullScreen();
      return;
    case 'checkForUpdates':
      // The answer comes in the update popup (src/features/update/), whatever it is: `retry` is the menu's own check.
      await window.avb.actOnUpdate(await parsedPayload('update:act', { action: 'retry' }));
      return;
    case 'about':
      await showAbout(translate);
      return;
    case 'quit':
      await quit(translate);
      return;
    case 'close':
      await runHostCommand('closeWindow');
      return;
    case 'minimize':
      await runHostCommand('minimize');
      return;
    case 'zoomWindow':
      await runHostCommand('maximize');
      return;
    case 'openInBrowser':
      await runHostCommand('openInBrowser');
      return;
    case 'signOut':
      await signOut(translate);
      return;
    // The page's surroundings keep these (menuAvailability.ts): their rows are disabled.
    case 'bringAllToFront':
    case 'hide':
    case 'hideOthers':
    case 'resetZoom':
    case 'services':
    case 'showAll':
    case 'toggleDevTools':
    case 'zoomIn':
    case 'zoomOut':
      return;
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}

async function toggleFullScreen(): Promise<void> {
  if (clientKind() === 'shell') {
    await runHostCommand('fullScreen');
  } else if (document.fullscreenElement === null) {
    await document.documentElement.requestFullscreen();
  } else {
    await document.exitFullscreen();
  }
}

async function showAbout(translate: Translator): Promise<void> {
  const version = text(record(await window.avb.appHostVersion())['version']);
  askPerson({
    kind: 'notice',
    id: crypto.randomUUID(),
    tone: 'info',
    title: translate('menu.app.about'),
    message: `Webstudio ${version}`,
    detail: translate(clientKind() === 'shell' ? 'host.menu.aboutWindow' : 'host.menu.aboutTab'),
    buttons: [translate('ui.close')],
    answer: () => undefined,
  });
}

async function quit(translate: Translator): Promise<void> {
  // The desktop window asks for itself, as its close button does; from a tab this stops the server every other tab uses too.
  if (clientKind() === 'shell') {
    await runHostCommand('closeWindow');
    return;
  }
  const sure = await confirmDialog({
    title: translate('host.menu.quitTitle'),
    body: translate('host.menu.quitBody'),
    confirmLabel: translate('host.menu.quitConfirm'),
  });
  if (sure !== false) {
    await runHostCommand('quit');
  }
}

/**
 * Ends every browser's session with this server (electron/http/sessionSecret.ts): a session outlives the server's
 * restarts, so this is how a person takes it back from a browser they no longer use. The server ends this page's
 * connection too, and the page then shows what a browser without a session is shown.
 */
async function signOut(translate: Translator): Promise<void> {
  const sure = await confirmDialog({
    title: translate('host.menu.signOutTitle'),
    body: translate('host.menu.signOutBody'),
    confirmLabel: translate('host.menu.signOutConfirm'),
  });
  if (sure === false) {
    return;
  }
  // Whatever the answer, the page starts over: signed out, it shows what a browser without a session is shown; refused
  // (the session was already gone), the same. A server that does not answer at all rejects, and that is said.
  await fetch(PAGE_ROUTES.signOut, { method: 'POST', cache: 'no-store' });
  window.location.reload();
}
