// Where the services can read a file the person dropped on the page.
//
// Electron's window knows the file's own path (`window.avb.getFilePath`), and the services read it where it lies. A
// browser tells a page nothing about where a file came from, so the tab's transport (./transport/browserBridge.ts)
// sends the file's bytes to the server, which keeps a copy for as long as it runs and answers the copy's path. The
// callers below hand either path to the same channels (`assets:upload`, `files:import`, …), which copy from it.
//
// A dropped folder has no bytes to send: it has a path in Electron's window only (src/features/welcome/FolderDropHost.tsx).

type FileSender = (file: File) => Promise<string>;

let sendToServer: FileSender | undefined;

/** Says dropped files reach the services by `send`, which answers the path of the server's copy. */
export function sendDroppedFilesWith(send: FileSender): void {
  sendToServer = send;
}

/**
 * The path of each of `files` the services can read, in order; a file with neither a path nor a way to be sent is
 * left out, as a file without a path always was. Rejects when sending one fails: nothing was copied anywhere yet,
 * and the caller says so with its other failures.
 */
export async function droppedFilePaths(files: readonly File[]): Promise<readonly string[]> {
  const paths: string[] = [];
  // One at a time: a drop of many large files would otherwise all be in flight at once.
  for (const file of files) {
    const own = window.avb.getFilePath(file);
    if (own !== undefined && own !== '') {
      paths.push(own);
    } else if (sendToServer !== undefined) {
      paths.push(await sendToServer(file));
    }
  }
  return paths;
}
