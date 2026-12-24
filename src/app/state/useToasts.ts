// The window's toasts, and failures said the way the app says any failure. One stack for the life of the window: the
// start screen and the project it opens draw the same one, so a toast reported just before a project opens is still
// there after it.
import { useCallback, useMemo } from 'react';
import { useToastStack, type ToastKind, type ToastNotice } from '../../features/notifications/useToastStack';
import { useErrorToasts, type ToastOptions } from '../../ui/errorNotices';
import { failureText } from '../../lib/failureText';

export type Toasts = ReturnType<typeof useToasts>;

export function useToasts() {
  const { notices, push, dismiss } = useToastStack<ToastNotice>();
  useErrorToasts(push, dismiss);
  const showToast = useCallback(
    (message: string, kind: ToastKind = 'info', options: ToastOptions = {}) => {
      push({ id: crypto.randomUUID(), message, kind, ...options });
    },
    [push],
  );
  const reportFailure = useCallback((error: unknown) => showToast(failureText(error), 'error'), [showToast]);
  return useMemo(() => ({ notices, dismissToast: dismiss, reportFailure, showToast }), [notices, dismiss, reportFailure, showToast]);
}
