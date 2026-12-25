// A copy the browser wants a press for (./refusedCopies.ts): the text, and the button whose press copies it.
import { useState } from 'react';
import type { HostAnswer } from '../../../shared/ipc/hostAsks';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { Button } from '../../ui/Button';
import type { OpenQuestion } from '../../ui/hostQuestions';
import Popup from '../../ui/Popup';

export function CopyDialog({
  question,
  answer,
}: {
  readonly question: Extract<OpenQuestion, { readonly kind: 'copy' }>;
  readonly answer: (answer: HostAnswer) => void;
}) {
  const translate = useTranslate();
  const [state, setState] = useState<'idle' | 'refused'>('idle');
  return (
    <Popup className="modal confirm-dialog" role="alertdialog" label={translate('host.copy.title')} onClose={() => answer({ kind: 'dismissed' })}>
      {({ finish }) => (
        <>
          <div className="modal-header">{translate('host.copy.title')}</div>
          <div className="modal-body confirm-body">
            <div className="copy-dialog-text">{question.text}</div>
            <div>{translate(state === 'refused' ? 'ai.common.copyFailed' : 'host.copy.body')}</div>
          </div>
          <div className="modal-footer">
            <Button variant="plain" data-no-first-focus="" onClick={() => finish(() => answer({ kind: 'dismissed' }))}>
              {translate('ui.cancel')}
            </Button>
            <Button
              variant="primary"
              autoFocus
              onClick={() => {
                // Written before anything else happens, while the press still counts.
                void question.copy().then((copied) => (copied ? finish(() => answer({ kind: 'copied' })) : setState('refused')));
              }}
            >
              {translate('host.copy.action')}
            </Button>
          </div>
        </>
      )}
    </Popup>
  );
}
