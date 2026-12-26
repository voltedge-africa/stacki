// Who main listens to. Every IPC channel but the boot ones (boot/bootChannels.ts,
// which asks the same question itself) is registered through this guard, and
// answers only the app window's own top frame: the one page the preload gives
// the bridge to (preload/preload.ts). A preview frame, an app's frame or another
// window runs the previewed site's or the app's code, so a message from one is
// refused before its payload is read, whatever it claims to be.
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import type { ChannelRegistry } from '../host/channelRegistry';

type SenderEvent = Pick<IpcMainInvokeEvent, 'sender' | 'processId' | 'frameId'>;

export type AppWindowCheck = (event: SenderEvent) => boolean;

/**
 * Whether a message came from `contents`'s top frame. The frame is named by the process and frame ids the
 * message carries, not by `senderFrame`, which reads as null once that frame has gone: a message the page sent
 * just before a reload is still the page's.
 */
export function isAppWindowSender(event: SenderEvent, contents: WebContents | undefined): boolean {
  if (contents === undefined || event.sender !== contents) {
    return false;
  }
  const top = contents.mainFrame;
  return event.processId === top.processId && event.frameId === top.routingId;
}

/**
 * The native `ipcMain` behind the guard, as the registry the services register on (host/channelRegistry.ts): an
 * invoke from anyone but the app's window is rejected, a one-way message dropped. A channel carries one value.
 */
export function guardIpcSenders(ipcMain: Pick<IpcMain, 'handle' | 'on'>, fromAppWindow: AppWindowCheck): Pick<ChannelRegistry, 'handle' | 'on'> {
  return {
    handle: (channel, listener) => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, input: unknown) => {
        if (!fromAppWindow(event)) {
          throw new Error(`Refused: ${channel} answers only Webstudio’s own window`); // i18n-ignore: only a frame that should not be asking sees it.
        }
        return listener(event, input);
      });
    },
    on: (channel, listener) => {
      ipcMain.on(channel, (event: IpcMainEvent, input: unknown) => {
        if (fromAppWindow(event)) {
          listener(event, input);
        } else {
          console.warn(`[ipc] ${channel}: dropped a message from a frame that is not Webstudio’s window`);
        }
      });
    },
  };
}
