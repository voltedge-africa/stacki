// A notice the server has nowhere else to show (Electron's message box): its words come translated from the server.
import { useState } from 'react';
import type { HostAnswer, NoticeQuestion } from '../../../shared/ipc/hostAsks';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { Button } from '../../ui/Button';
import { CheckBox } from '../../ui/CheckBox';
import Popup from '../../ui/Popup';

export function NoticeDialog({ question, answer }: { readonly question: NoticeQuestion; readonly answer: (answer: HostAnswer) => void }) {
  const translate = useTranslate();
  const [checked, setChecked] = useState(question.checkbox?.checked ?? false);
  const buttons = question.buttons.length > 0 ? question.buttons : [translate('ui.close')];
  return (
    <Popup className="modal confirm-dialog" role="alertdialog" label={question.title} onClose={() => answer({ kind: 'dismissed' })}>
      {({ finish }) => (
        <>
          <div className="modal-header">{question.message}</div>
          {(question.detail !== undefined || question.checkbox !== undefined) && (
            <div className="modal-body confirm-body">
              {question.detail !== undefined && <div>{question.detail}</div>}
              {question.checkbox !== undefined && (
                <CheckBox checked={checked} label={question.checkbox.label} onToggle={() => setChecked((current) => !current)} />
              )}
            </div>
          )}
          <div className="modal-footer">
            {buttons.map((label, index) => (
              <Button
                key={label}
                variant={index === 0 ? 'primary' : 'plain'}
                autoFocus={index === 0}
                onClick={() => finish(() => answer({ kind: 'notice', button: index, checked }))}
              >
                {label}
              </Button>
            ))}
          </div>
        </>
      )}
    </Popup>
  );
}
