// File > Open Project…, the same on the start screen and in a project: the folder picker, then `open` with an Astro
// project's folder. Anything else is answered by the screen on show, as for a dropped folder.
import { useEffect } from 'react';
import { chooseSiteFolder } from '../../features/welcome/welcomeBridge';
import { receiveOpenedFolder } from '../../features/welcome/FolderDropHost';
import { windowHeld } from '../../ui/busyLock';

/** `open` and `report` are stable, or the menu is listened to again at every render. */
export function useOpenProjectMenu(open: (projectPath: string) => void | Promise<void>, report: (error: unknown) => void): void {
  useEffect(() => {
    const choose = async (): Promise<void> => {
      const picked = await chooseSiteFolder();
      if (!picked.ok) {
        throw new Error(picked.error);
      }
      const choice = picked.value;
      if (choice.kind === 'canceled') {
        return;
      }
      if (choice.kind !== 'astro') {
        receiveOpenedFolder(choice);
        return;
      }
      await open(choice.projectPath);
    };
    const stop = window.avb.onMenu('openProject', () => {
      // Leaving or switching the project waits while a cover holds the window: the work under it is this project's.
      if (!windowHeld()) {
        void choose().catch(report);
      }
    });
    return () => stop?.();
  }, [open, report]);
}
