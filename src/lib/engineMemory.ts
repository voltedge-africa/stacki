// What the browser engine does with memory a page lets go of, where that decides whether letting go is worth anything.

/**
 * Whether unloading a frame's page gives its memory back to the system. WebKit does not (measured on WebKitGTK 2.52,
 * the desktop shell's engine on Linux): its process keeps what a released page held, and drawing the picture that
 * stands for the page adds to it, so a resting editor was 5 to 20 MB larger for having let its canvas go. Chromium
 * does: its frames of another site have processes of their own, which end with them.
 */
export function releasedFramesGiveMemoryBack(userAgent: string): boolean {
  return !/AppleWebKit/.test(userAgent) || /Chrom(?:e|ium)/.test(userAgent);
}
