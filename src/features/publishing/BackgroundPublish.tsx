// The publish of a project that is not open. A running publish carries on after its project is closed, so every title bar
// shows it: a chip that opens the same popup, with Stop. It asks once when its title bar appears and polls only while
// that run is active. The popup is loaded when it is first opened: the start screen's title bar is part of a cold start.
import { lazy, Suspense, useEffect, useState } from 'react';
import type { BackgroundPublish as Background, PublishRunId } from '../../../shared/properties/publishState';
import type { MessageKey } from '../../../shared/properties/i18n/messageRef';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { Button } from '../../ui/Button';
import { reportFailureToast } from '../../ui/errorNotices';
import { dismissPublish, readBackgroundPublish, stopPublish } from './publishBridge';
import './backgroundPublish.css';

const PublishStatus = lazy(() => import('./PublishStatus').then((module) => ({ default: module.PublishStatus })));

const POLL_INTERVAL_MS = 2000;
const NONE: Background = { kind: 'none' };

interface Props {
  /** Absent on the start screen. */
  readonly openProject?: string;
  /**
   * Whether the title bar draws a Publish button for the open project, which is where its publish is followed. A role
   * without one (and View as) has no other way to see it, so the chip shows it too. Defaults to true.
   */
  readonly publishButton?: boolean;
}

export function BackgroundPublish({ openProject, publishButton = true }: Props) {
  const translate = useTranslate();
  const { background, setBackground } = useBackgroundPublish(publishButton ? openProject : undefined);
  const [open, setOpen] = useState(false);
  if (background.kind === 'none') {
    return undefined;
  }
  const { run, state, projectName } = background;
  // The name keeps its own direction inside the sentence: it may read the other way.
  const label = translate(chipMessage(state.kind), { project: `\u2068${projectName}\u2069` });
  const close = () => {
    setOpen(false);
    // A finished outcome has now been read; a running one stays in the title bar.
    if (state.kind !== 'running') {
      setBackground(NONE);
      void dismissPublish(run).catch(reportFailureToast);
    }
  };
  const stop = (stopping: PublishRunId) => {
    stopPublish(stopping)
      .then((next) => setBackground(next.kind === 'idle' ? NONE : { kind: 'publish', run: stopping, projectName, state: next }))
      .catch(reportFailureToast);
  };
  return (
    <>
      <Button className="titlebar-btn publish-background" data-state={state.kind} data-tooltip={label} onClick={() => setOpen(true)}>
        <span>{label}</span>
      </Button>
      {open && (
        <Suspense fallback={undefined}>
          <PublishStatus state={state} close={close} stop={() => stop(run)} projectName={projectName} closableWhileRunning />
        </Suspense>
      )}
    </>
  );
}

function useBackgroundPublish(openProject: string | undefined) {
  const [background, setBackground] = useState<Background>(NONE);
  useEffect(() => {
    let disposed = false;
    void readBackgroundPublish(openProject)
      .then((next) => {
        if (!disposed) {
          setBackground(next);
        }
      })
      // With nothing to say there is no chip; the next title bar asks again.
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [openProject]);
  useEffect(() => {
    if (background.kind !== 'publish' || background.state.kind !== 'running') {
      return undefined;
    }
    let disposed = false;
    // Each answer schedules the next question; questions never overlap.
    const timer = setTimeout(() => {
      readBackgroundPublish(openProject).then(
        (next) => (disposed ? undefined : setBackground(next)),
        // A question that failed is asked again.
        () => (disposed ? undefined : setBackground({ ...background })),
      );
    }, POLL_INTERVAL_MS);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [background, openProject]);
  return { background, setBackground };
}

function chipMessage(kind: Extract<Background, { kind: 'publish' }>['state']['kind']): MessageKey {
  switch (kind) {
    case 'running':
      return 'publish.background.running';
    case 'done':
    case 'review-open':
      return 'publish.background.done';
    case 'failed':
      return 'publish.background.failed';
    case 'stopped':
      return 'publish.background.stopped';
  }
}
