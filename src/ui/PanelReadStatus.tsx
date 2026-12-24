import React from 'react';
import type { PanelData } from '../lib/usePanelData';
import { Button } from './Button';
import { useTranslate } from '../lib/i18n/useTranslate';

export function PanelReadStatus({
  state,
  label,
  retry,
  layout = 'rows',
}: {
  readonly state: PanelData<unknown>;
  readonly label: string;
  readonly retry: () => Promise<void>;
  readonly layout?: 'rows' | 'assets' | 'history';
}) {
  const translate = useTranslate();
  if (state.kind === 'loading') {
    return (
      <div className={`panel-loading panel-loading-layout-${layout}`} role="status" aria-label={translate('ui.panelStatus.loading', { label })}>
        <div className="panel-loading-rows" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </div>
    );
  }
  // A failed refresh says so beside the content it kept, with the same retry.
  const message = state.kind === 'error' ? state.message : state.refreshError;
  if (message !== undefined) {
    return (
      <div className="props-empty" role="alert">
        <p>{message}</p>
        <Button variant="ghost" onClick={() => void retry()}>
          {translate('ui.retry')}
        </Button>
      </div>
    );
  }
  return undefined;
}
