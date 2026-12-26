// The three systems Webstudio runs on. Node names more platforms than that; each of the others (the BSDs) has the
// freedesktop tools Linux has, and is treated as Linux.

export type OperatingSystem = 'linux' | 'macos' | 'windows';

export const OPERATING_SYSTEM: OperatingSystem = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
