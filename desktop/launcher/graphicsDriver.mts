// Which graphics driver the window's processes load, on Linux.
//
// Why: the system's EGL loader (glvnd) reads every vendor's driver it has a file for, and asks each in turn. On a
// computer whose only graphics card is NVIDIA's, with NVIDIA's driver running it, that loads Mesa's driver as well,
// which nothing then uses: 39 MB over the shell and the page's process, measured (docs/plans/thin-client.md, "Measured
// results"). Naming NVIDIA's file leaves Mesa unread and changes nothing about what draws: NVIDIA's driver is the one
// the loader would have picked.
//
// It is told only when nothing else could be the answer: every card is NVIDIA's, its own driver is loaded, its vendor
// file is there, and the person has not named a driver themselves. A computer with two cards (a laptop that shows its
// screen through one and renders on the other) needs both drivers and is left as it is.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isRecord } from '../bridge/shellResult.ts';

const NVIDIA_VENDOR_ID = '0x10de';
/** The variables glvnd reads to know which vendors' drivers to load; a person who set either has chosen. */
const VENDOR_VARIABLES = ['__EGL_VENDOR_LIBRARY_FILENAMES', '__EGL_VENDOR_LIBRARY_DIRS'] as const;
/** Where glvnd looks for vendor files, in its order. */
const VENDOR_FOLDERS = ['/etc/glvnd/egl_vendor.d', '/usr/share/glvnd/egl_vendor.d'] as const;

export interface GraphicsFacts {
  readonly platform: NodeJS.Platform;
  /** The maker of each graphics card, as the kernel names it (`0x10de`). */
  readonly cardVendors: readonly string[];
  /** Whether NVIDIA's own driver runs the card: the open `nouveau` driver is Mesa's and needs Mesa. */
  readonly nvidiaDriverLoaded: boolean;
  /** The vendor file that names NVIDIA's EGL library, when there is one. */
  readonly nvidiaVendorFile: string | undefined;
}

/** The variables to add to the shell's environment: one naming NVIDIA's driver, or none. */
export function graphicsDriverVariables(facts: GraphicsFacts, environment: NodeJS.ProcessEnv): Readonly<Record<string, string>> {
  if (facts.platform !== 'linux' || VENDOR_VARIABLES.some((name) => (environment[name] ?? '') !== '')) {
    return {};
  }
  const onlyNvidia = facts.cardVendors.length > 0 && facts.cardVendors.every((vendor) => vendor === NVIDIA_VENDOR_ID);
  if (!onlyNvidia || !facts.nvidiaDriverLoaded || facts.nvidiaVendorFile === undefined) {
    return {};
  }
  return { __EGL_VENDOR_LIBRARY_FILENAMES: facts.nvidiaVendorFile };
}

/** Reads the facts from the running system. Anything unreadable is the absence of the fact, which changes nothing. */
export function readGraphicsFacts(platform: NodeJS.Platform = process.platform): GraphicsFacts {
  if (platform !== 'linux') {
    return { platform, cardVendors: [], nvidiaDriverLoaded: false, nvidiaVendorFile: undefined };
  }
  return {
    platform,
    cardVendors: cardVendors('/sys/class/drm'),
    nvidiaDriverLoaded: fs.existsSync('/proc/driver/nvidia/version'),
    nvidiaVendorFile: VENDOR_FOLDERS.flatMap(nvidiaVendorFiles)[0],
  };
}

/** The makers of the cards under `/sys/class/drm`: `card0`, `card1`, and not their outputs (`card1-DP-1`). */
function cardVendors(folder: string): readonly string[] {
  let names: readonly string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^card\d+$/.test(name))
    .flatMap((name) => {
      try {
        return [
          fs
            .readFileSync(path.join(folder, name, 'device', 'vendor'), 'utf8')
            .trim()
            .toLowerCase(),
        ];
      } catch {
        // A card with no device behind it (a virtual one) has no maker to read, and is not NVIDIA's.
        return ['unknown'];
      }
    });
}

/** The vendor files of a folder whose library is NVIDIA's, in name order (the order glvnd reads them in). */
function nvidiaVendorFiles(folder: string): readonly string[] {
  let names: readonly string[];
  try {
    names = fs.readdirSync(folder).sort();
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith('.json') && isNvidiaVendorFile(path.join(folder, name))).map((name) => path.join(folder, name));
}

function isNvidiaVendorFile(file: string): boolean {
  try {
    return namesNvidiaLibrary(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return false;
  }
}

/** Whether a vendor file's content (`{ "ICD": { "library_path": "libEGL_nvidia.so.0" } }`) names NVIDIA's library. */
export function namesNvidiaLibrary(content: unknown): boolean {
  if (!isRecord(content) || !isRecord(content['ICD'])) {
    return false;
  }
  const library = content['ICD']['library_path'];
  return typeof library === 'string' && path.basename(library).startsWith('libEGL_nvidia');
}
