// The dry run of a change to a project's lint audits, in the app's own dialog, before anything is written: what will be
// installed (the packages, at their exact versions, and the command behind "Show command"), the files and the lines that change (highlighted,
// the shared "Review changes" view), the rules left alone because the project already sets them, and the one or two
// lines a config written as code needs to read Webstudio's file. Those lines are written only when the person approves
// them; "Not now" writes Webstudio's own files and leaves their config as it is.
import { useEffect, useRef, type ReactNode } from 'react';
import type { LintPlan } from '../../../../shared/properties/lintAudits/lintAuditsTypes';
import { useTranslate } from '../../../lib/i18n/useTranslate';
import { Button } from '../../../ui/Button';
import Popup from '../../../ui/Popup';
import { InstallNote, PlanContents } from './LintPlanReview';

/** What the person chose: write the plan (with or without the wiring), or nothing. */
export type LintPlanAnswer = { readonly kind: 'apply'; readonly wiring: 'approved' | undefined } | { readonly kind: 'not-now' } | { readonly kind: 'cancel' };

export function LintPlanDialog(props: {
  readonly title: string;
  /** One plain sentence on what the change does. */
  readonly summary?: ReactNode;
  readonly plan: LintPlan;
  readonly applyLabel: string;
  readonly danger?: boolean;
  readonly onAnswer: (answer: LintPlanAnswer) => void;
}) {
  const translate = useTranslate();
  // The dialog opens on its buttons, as the app's confirmations do: Cancel for a removal, so a stray Return deletes nothing,
  // the main action otherwise. Left to the first focusable element, focus would land on the diff.
  const cancelRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => (props.danger === true ? cancelRef.current : (mainRef.current ?? cancelRef.current))?.focus());
    return () => cancelAnimationFrame(frame);
  }, [props.danger]);
  const { plan } = props;
  const wiring = plan.wiring;
  // Only the wiring is left to do (a config that does not read Webstudio's file yet): Approve or Not now.
  const wiringOnly = wiring !== undefined && plan.changes.length === 0 && plan.install === undefined;
  return (
    <Popup className="modal lint-plan-dialog" label={props.title} onClose={() => props.onAnswer({ kind: 'cancel' })}>
      {({ close, finish }) => (
        <>
          <div className="modal-header">{props.title}</div>
          <div className="modal-body lint-plan-body">
            {props.summary !== undefined && <p className="lint-plan-summary">{props.summary}</p>}
            <PlanContents plan={plan} wiring="show" />
            <InstallNote plans={[plan]} />
          </div>
          <div className="modal-footer">
            {wiring?.mode === 'apply' ? (
              <>
                <button ref={cancelRef} onClick={close}>
                  {translate('ui.cancel')}
                </button>
                <button onClick={() => finish(() => props.onAnswer(wiringOnly ? { kind: 'not-now' } : { kind: 'apply', wiring: undefined }))}>
                  {translate('auditsUi.lint.wiring.notNow')}
                </button>
                <Button ref={mainRef} variant="primary" onClick={() => finish(() => props.onAnswer({ kind: 'apply', wiring: 'approved' }))}>
                  {translate('auditsUi.lint.wiring.approve')}
                </Button>
              </>
            ) : (
              <>
                <button ref={cancelRef} onClick={close}>
                  {translate('ui.cancel')}
                </button>
                {!wiringOnly && (
                  <Button
                    ref={mainRef}
                    variant={props.danger === true ? 'danger' : 'primary'}
                    onClick={() => finish(() => props.onAnswer({ kind: 'apply', wiring: undefined }))}
                  >
                    {props.applyLabel}
                  </Button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Popup>
  );
}
