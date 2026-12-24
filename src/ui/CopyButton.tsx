// Copies an error as shown, so it can be pasted into a search, an issue or a chat. One component, so every error surface (a toast,
// a panel that failed to draw, Studio's whole-page fallback) offers the same button.
import { useTranslate } from '../lib/i18n/useTranslate';
import type { MessageKey } from '../lib/i18n/localeContext';
import { useCopy, type CopyState } from './copyText';

const COPY_LABELS = [
  { state: 'idle', key: 'workspace.notifications.copy' },
  { state: 'copied', key: 'workspace.notifications.copied' },
  { state: 'failed', key: 'workspace.notifications.copyFailed' },
] as const satisfies readonly { readonly state: CopyState; readonly key: MessageKey }[];

// All three labels share one grid cell, so the button keeps the widest one's size in every language and nothing moves when it
// changes. The hidden ones are `visibility: hidden`, which also leaves them out of the button's name.
export function CopyButton({ text, className }: { readonly text: string; readonly className: string }) {
  const translate = useTranslate();
  const { state, copy } = useCopy();
  return (
    <button type="button" className={`copy-button ${className}`} onClick={() => copy(text)}>
      {COPY_LABELS.map((label) => (
        <span key={label.state} data-shown={label.state === state}>
          {translate(label.key)}
        </span>
      ))}
    </button>
  );
}
