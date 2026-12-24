// The browser the by-hand browser tests launch: CHROME_PATH when set, else installed Chrome on macOS (where it
// has the codecs Playwright's build lacks) and Playwright's own Chromium elsewhere, where that path does not exist.
import { chromium } from 'playwright';

export function browserPath(): string {
  return (
    process.env['CHROME_PATH'] ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : chromium.executablePath())
  );
}
