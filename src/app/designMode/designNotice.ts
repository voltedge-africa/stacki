// Design mode (experimental, removable: docs/design-mode/REMOVE.md): what the window says after its next reload, kept in the
// window's session storage, which a reload keeps. Entering, leaving and sending each reload the window (designActions.ts).
const NOTICE_KEY = 'webstudio-design-mode-notice';
export type DesignNotice = 'entered' | 'left' | 'sent';

export function noteForReload(notice: DesignNotice): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, notice);
  } catch {
    // Without storage the toast is skipped; the bar itself still says Design mode is on.
  }
}

/** The notice left for this load, without taking it. */
export function designNotice(): DesignNotice | undefined {
  try {
    const notice = sessionStorage.getItem(NOTICE_KEY);
    return notice === 'entered' || notice === 'left' || notice === 'sent' ? notice : undefined;
  } catch {
    return undefined;
  }
}

/** The notice left for this load, said once. */
export function takeDesignNotice(): DesignNotice | undefined {
  const notice = designNotice();
  try {
    sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    // Unreadable storage held no notice either.
  }
  return notice;
}
