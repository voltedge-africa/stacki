// The project file a file the page sent is a copy of. A browser gives a page a dropped file's name and bytes and never
// its path, so a file dragged from the project onto the chat is recognised by what it is: a file of the same name, the
// same size and the same bytes.
import fs from 'node:fs';
import path from 'node:path';
import { directoryEntries } from '../lib/directoryEntries';

/** Folders that hold no source of the project's: what a tool installed, built or keeps for itself. */
const PASSED_OVER = new Set(['node_modules', '.git', '.astro', 'dist', '.webstudio']);

/** The project-relative path (with `/`) of the file `copy` was made from, or undefined when the project has none. */
export async function fileCopiedFrom(projectPath: string, copy: string): Promise<string | undefined> {
  const name = path.basename(copy);
  const { size } = await fs.promises.stat(copy);
  let bytes: Buffer | undefined;
  // Bounded by the project's own folders: each is read once, and a link is not followed.
  for (let waiting = ['']; waiting.length > 0;) {
    const next: string[] = [];
    for (const folder of waiting) {
      const entries = await directoryEntries(path.join(projectPath, folder)).catch(() => []);
      for (const entry of entries) {
        const relative = folder === '' ? entry.name : `${folder}/${entry.name}`;
        if (entry.isDirectory() && !PASSED_OVER.has(entry.name)) {
          next.push(relative);
        } else if (entry.isFile() && entry.name === name) {
          const file = path.join(projectPath, relative);
          if ((await fs.promises.stat(file)).size === size) {
            bytes ??= await fs.promises.readFile(copy);
            if (bytes.equals(await fs.promises.readFile(file))) {
              return relative;
            }
          }
        }
      }
    }
    waiting = next;
  }
  return undefined;
}
