// Design mode (experimental; docs/design-mode/REMOVE.md lists how to take it out): when its code is wanted.
//
// Most projects never open it, so the mode itself (DesignModeHost.tsx) loads when it can matter: the window came up on a
// Design mode copy, a reload left it something to say, or the AI panel, whose header holds its button, has been opened.
// Once wanted it stays: the mode keeps its own state for as long as the project is open.
import { useEffect, useState } from 'react';
import type { ShellView } from '../App';
import { DesignModeHost } from '../appPanels';
import { designModeAvailable } from '../../../shared/ipc/designSession';
import { currentDesktopPlatform } from '../../lib/shortcutLabel';
import { designSession } from './designBridge';
import { designNotice } from './designNotice';

export function DesignModeGate({ app }: { readonly app: ShellView }) {
  const [wanted, setWanted] = useState(() => designNotice() !== undefined);
  const buttonShown = app.leftTab === 'ai';
  useEffect(() => {
    if (buttonShown) {
      setWanted(true);
    }
  }, [buttonShown]);
  useEffect(() => {
    let active = true;
    // A copy's window has the mode on from the start. A question that fails leaves the mode to its button.
    designSession({ op: 'state' }).then(
      (reply) => {
        if (active && reply.kind === 'state' && reply.state.kind === 'on') {
          setWanted(true);
        }
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);
  return wanted && designModeAvailable(currentDesktopPlatform()) ? <DesignModeHost app={app} /> : undefined;
}
