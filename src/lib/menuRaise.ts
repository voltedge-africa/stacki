// Raising a command of the application menu from inside the page, as Electron's native menu raises it from outside:
// every listener of `window.avb.onMenu(<name>)` hears it. The browser's transport says how (src/ipc/transport/
// browserBridge.ts); the menu bar in the page (src/features/menuBar/) asks. In Electron's window the native menu does
// it and nothing here is set.
import type { MenuEventName } from '../../shared/ipc/ipcEvents';

export type RaisedCommand = Exclude<MenuEventName, 'sound'>;

let raise: ((command: RaisedCommand) => void) | undefined;

export function raiseMenuCommandsWith(next: (command: RaisedCommand) => void): void {
  raise = next;
}

export function raiseMenuCommand(command: RaisedCommand): void {
  raise?.(command);
}
