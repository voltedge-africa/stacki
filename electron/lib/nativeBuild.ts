// Whether something installed was compiled for one major version of Node and no other.
//
// Why: a site that pins no version may still have installed, with the computer's Node, an add-on compiled against that
// Node's own binary interface (`better-sqlite3` is the common one). Another major version cannot load it, so such a
// site stays on the computer's. Add-ons built on Node-API ship as packages of their own per system and load anywhere.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** The name of the first such package found in these `node_modules` folders. */
export function installedNativeBuild(folders: readonly string[]): string | undefined {
  for (const modules of folders) {
    const found = packagesIn(modules).find((each) => isBuiltForOneMajor(each.folder));
    if (found !== undefined) {
      return found.name;
    }
  }
  return undefined;
}

interface Installed {
  readonly name: string;
  readonly folder: string;
}

/** Every package of a `node_modules` folder, and of pnpm's store inside it. */
function packagesIn(modules: string): readonly Installed[] {
  const store = path.join(modules, '.pnpm');
  return [...directPackages(modules), ...namesIn(store).flatMap((entry) => directPackages(path.join(store, entry, 'node_modules')))];
}

function directPackages(modules: string): readonly Installed[] {
  return namesIn(modules)
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) => (name.startsWith('@') ? namesIn(path.join(modules, name)).map((inner) => `${name}/${inner}`) : [name]))
    .map((name) => ({ name, folder: path.join(modules, name) }));
}

function isBuiltForOneMajor(folder: string): boolean {
  // What node-gyp and prebuild-install leave.
  if (namesIn(path.join(folder, 'build', 'Release')).some((name) => name.endsWith('.node'))) {
    return true;
  }
  // What node-gyp-build ships: a file for each system, named for the interface it was built against.
  const prebuilds = path.join(folder, 'prebuilds');
  return namesIn(prebuilds).some((system) => namesIn(path.join(prebuilds, system)).some((name) => name.includes('.abi') && name.endsWith('.node')));
}

function namesIn(folder: string): readonly string[] {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
}
