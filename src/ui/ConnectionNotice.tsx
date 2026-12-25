// Says the page has lost its server: at the bottom of the window, over whatever is up, for as long as it lasts. What
// is typed meanwhile is not saved, so it is said at once and stays; "Try again" asks now instead of at the next try,
// and the notice goes by itself when the server answers (src/lib/serverLink.ts).
//
// Its words are among the start screen's (src/lib/i18n/): nothing more can be fetched once the server is gone.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { onServerLink, retryServerLink, serverLink } from '../lib/serverLink';
import { useTranslate } from '../lib/i18n/useTranslate';
import { Button } from './Button';
import './connectionNotice.css';

/** A server that is back within this was hardly gone: a notice that blinks says nothing. */
const QUIET_MS = 600;

export function ConnectionNotice() {
  const translate = useTranslate();
  const link = useSyncExternalStore(onServerLink, serverLink);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (link === 'open') {
      setShown(false);
      return undefined;
    }
    const timer = setTimeout(() => setShown(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [link]);
  if (!shown) {
    return undefined;
  }
  return (
    <div className="connection-notice" role="alert">
      <div className="connection-notice-words">
        <strong>{translate('recovery.connection.title')}</strong>
        <span>{translate('recovery.connection.body')}</span>
      </div>
      <Button variant="primary" onClick={retryServerLink}>
        {translate('ui.retry')}
      </Button>
    </div>
  );
}
