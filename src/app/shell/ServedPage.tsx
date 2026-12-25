// What only a page the server serves needs, on whatever screen is up: the server's questions to the person
// (src/features/hostAsk/) and word of a lost connection (src/ui/ConnectionNotice.tsx),
// and what browsers do differently from Electron: a refused copy, a pinch, ⌘B. Mounted by src/main.tsx beside
// the app, so neither goes when a screen gives way to another. Electron's window has the system's dialogs and no
// connection to lose.
import { useEffect } from 'react';
import { HostAskHost } from '../../features/hostAsk/HostAskHost';
import { catchRefusedCopies } from '../../features/hostAsk/refusedCopies';
import { answerMarkKeys } from '../../../shared/page/markKeys';
import { clientPlatform } from '../../lib/clientPlatform';
import { sendPinchAsWheel } from '../../lib/pinchAsWheel';
import { ConnectionNotice } from '../../ui/ConnectionNotice';

export function ServedPage() {
  useEffect(() => catchRefusedCopies(navigator.clipboard), []);
  useEffect(() => sendPinchAsWheel(window), []);
  useEffect(
    () =>
      answerMarkKeys(window, { primary: clientPlatform() === 'darwin' ? 'meta' : 'control', editors: '.html-content, .inline-html-content, .rich-content' }),
    [],
  );
  return (
    <>
      <HostAskHost />
      <ConnectionNotice />
    </>
  );
}
