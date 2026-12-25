// What only a page the server serves needs, on whatever screen is up: the server's questions to the person
// (src/features/hostAsk/) and word of a lost connection (src/ui/ConnectionNotice.tsx). Mounted by src/main.tsx beside
// the app, so neither goes when a screen gives way to another. Electron's window has the system's dialogs and no
// connection to lose.
import { HostAskHost } from '../../features/hostAsk/HostAskHost';
import { ConnectionNotice } from '../../ui/ConnectionNotice';

export function ServedPage() {
  return (
    <>
      <HostAskHost />
      <ConnectionNotice />
    </>
  );
}
