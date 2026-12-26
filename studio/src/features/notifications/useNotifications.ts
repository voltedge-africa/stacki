import { useErrorToasts } from '../../../vendor/webstudio/src/ui/errorNotices';
import { useCallback, useEffect } from 'react';
import { useToastStack, type ToastNotice } from '../../../vendor/webstudio/src/features/notifications/useToastStack';
import { failureText } from '../../../vendor/webstudio/src/lib/failureText';
import type { ToastKind } from '../../../vendor/webstudio/src/ui/toastNotice';
import { ActionableNotice, type NoticeDetails } from './notice';
import { DEMO_NOTICE_EVENT, DEMO_NOTICE_READY_EVENT, parseDemoNotice } from './demoNotice';

export type StudioNotice = ToastNotice & NoticeDetails;

export function noticeKind(problem: unknown): ToastKind {
  if (problem instanceof ActionableNotice) {
    return 'info';
  }
  return problem instanceof Error ? 'error' : 'info';
}

export function useNotifications() {
  const { notices, push, dismiss } = useToastStack<StudioNotice>();
  useErrorToasts(push, dismiss);
  useEffect(() => {
    const receive = (event: Event) => {
      const message = event instanceof CustomEvent ? parseDemoNotice(event.detail) : undefined;
      if (message !== undefined) {
        push({ id: crypto.randomUUID(), message, kind: 'info' });
      }
    };
    window.addEventListener(DEMO_NOTICE_EVENT, receive);
    window.dispatchEvent(new Event(DEMO_NOTICE_READY_EVENT));
    return () => window.removeEventListener(DEMO_NOTICE_EVENT, receive);
  }, [push]);
  // `asked` is the severity a shared panel names (`showToast(message, 'error')`); without it a thrown or wrapped failure is an
  // error and plain text is news. A failure that is only text must be wrapped or given 'error', or it times out like news.
  const report = useCallback(
    (problem: unknown, asked?: ToastKind) => {
      const message = typeof problem === 'string' ? problem : failureText(problem);
      if (message) {
        push({
          id: crypto.randomUUID(),
          message,
          kind: asked ?? noticeKind(problem),
          ...(problem instanceof ActionableNotice ? problem.details : {}),
        });
      }
    },
    [push],
  );
  const performAction = (notice: StudioNotice) => {
    if (notice.action) {
      dismiss(notice.id);
      void Promise.resolve().then(notice.action.run).catch(report);
    }
  };
  return { notices, performAction, report, dismiss };
}
