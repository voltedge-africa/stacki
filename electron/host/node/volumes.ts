// The disks, sticks and network folders mounted on this computer, for the folder browser's list of places
// (nativeDialogs.ts). Windows' drives are listed there: they come from a command, not from the file system.
import fs from 'node:fs';
import path from 'node:path';

export interface PickerPlace {
  readonly kind: 'home' | 'root' | 'volume' | 'drive';
  readonly path: string;
  /** The volume's own name, when it has one. The interface names the rest in the person's language. */
  readonly label: string | undefined;
}

export async function mountedVolumes(platform: NodeJS.Platform): Promise<readonly PickerPlace[]> {
  if (platform === 'darwin') {
    return macVolumes('/Volumes');
  }
  try {
    return linuxVolumes(await fs.promises.readFile('/proc/self/mountinfo', 'utf8'));
  } catch {
    return []; // Another Unix, or a container without /proc.
  }
}

/** macOS mounts every volume under /Volumes, where the start-up disk is a link to `/` and so already listed. */
export async function macVolumes(folder: string): Promise<readonly PickerPlace[]> {
  try {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => ({ kind: 'volume', path: path.join(folder, entry.name), label: entry.name }));
  } catch {
    return [];
  }
}

/** File systems that are another computer, or a phone, or Windows seen from WSL: no disk of their own to recognise them by. */
const REMOTE = /^(?:nfs4?|cifs|smb3?|smbfs|9p|drvfs|ceph|glusterfs|afs|davfs|fuse\.(?:sshfs|rclone|davfs2?|s3fs|jmtpfs|simple-mtpfs))$/;
/** Where people and desktops mount things. */
const FOR_PEOPLE = /^\/(?:media|mnt|run\/media)\//;
/** The system's own: start-up partitions, snap packages, container layers. */
const SYSTEM = /^\/(?:boot|efi|snap|var|usr|etc|proc|sys|dev|run(?!\/media\/)|nix|gnu)(?:\/|$)/;

/** The volumes in a `/proc/self/mountinfo`. Exported for its test. */
export function linuxVolumes(mountinfo: string): readonly PickerPlace[] {
  const places = new Map<string, PickerPlace>();
  for (const line of mountinfo.split('\n')) {
    // `36 35 98:0 /root /mount/point options … - type source options`, with optional fields before the dash.
    const [before = '', after = ''] = line.split(' - ');
    const point = unescaped(before.split(' ')[4] ?? '');
    const [type = '', source = ''] = after.split(' ');
    if (point === '' || point === '/' || SYSTEM.test(point)) {
      continue;
    }
    const isDisk = source.startsWith('/dev/') && !source.startsWith('/dev/loop');
    if (isDisk || REMOTE.test(type) || (FOR_PEOPLE.test(point) && type !== 'autofs')) {
      places.set(point, { kind: 'volume', path: point, label: path.posix.basename(point) });
    }
  }
  return [...places.values()];
}

/** The kernel writes a space, tab, newline or backslash in a path as three octal digits; the rest is as it is. */
function unescaped(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_whole, digits: string) => String.fromCharCode(Number.parseInt(digits, 8)));
}
