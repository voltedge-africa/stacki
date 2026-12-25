// The editor's side of resting (src/lib/pageIdle.ts): the watch runs while a project is open, and the server's news
// that changes what the canvas shows wakes the page, so a person who saves a file in their own code editor sees it on
// a canvas that had been let go. On the start screen there is nothing to let go, and no watch.
import { useEffect } from 'react';
import { startPageIdle, wakePageForNews } from '../../lib/pageIdle';

/**
 * The server's events after which the canvas, as it would be drawn now, differs from the picture standing for it: the
 * project's files, styles, assets and content, and the dev server going or coming back. Output that changes nothing
 * on the canvas (a log line, a terminal's text, progress) is not among them, or a busy terminal would keep the page awake.
 */
const CANVAS_NEWS = [
  'onDevProjectChange',
  'onPageMaybeChanged',
  'onCssChanged',
  'onAssetsChanged',
  'onCmsChanged',
  'onFsChanged',
  'onFilesChanged',
  'onDevRestart',
  'onDevExit',
] as const satisfies readonly (keyof Window['avb'])[];

export function usePageIdleWatch(projectPath: string | undefined): void {
  useEffect(() => {
    if (projectPath === undefined) {
      return undefined;
    }
    const stopWatch = startPageIdle();
    const stops = CANVAS_NEWS.map((name) => {
      // The bridge arrives with the server, which a newer page may outrun: an event it does not have is not heard.
      const subscribe: unknown = window.avb[name];
      return typeof subscribe === 'function' ? window.avb[name](wakePageForNews) : undefined;
    });
    return () => {
      for (const stop of stops) {
        stop?.();
      }
      stopWatch();
    };
  }, [projectPath]);
}
