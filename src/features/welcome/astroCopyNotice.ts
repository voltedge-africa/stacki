// What a finished Astro copy says in toasts. Apart from the dialog that makes the copy, because the screen that opened the
// dialog says it, and the dialog's code loads only when it is shown (welcomeDialogs.ts).
import type { AstroCopyCreated } from '../../../shared/ipc/astroCopy';
import type { Translator } from '../../lib/i18n/localeContext';

export function announceAstroCopy(
  created: AstroCopyCreated,
  translate: Translator,
  showToast: (message: string, kind: 'success' | 'error' | 'info') => void,
): void {
  showToast(translate('welcome.copy.created'), 'success');
  if (created.keptAsFilesCount > 0) {
    showToast(translate('welcome.copy.keptAsFiles', { count: created.keptAsFilesCount, files: created.keptAsFiles.join(', ') }), 'info');
  }
  if (created.install.kind === 'failed') {
    showToast(translate('welcome.copy.installFailed', { detail: created.install.detail }), 'error');
  }
}
