// Studio's place to add or remove CMS connections: the same screen Desktop shows
// in Settings, in a dialog opened from the CMS panel's "Connect a CMS" row.
import { Button } from '../../../vendor/webstudio/src/ui/Button';
import Popup from '../../../vendor/webstudio/src/ui/Popup';
import { useTranslate } from '../../../vendor/webstudio/src/lib/i18n/useTranslate';
import { CloseIcon } from '../../../vendor/webstudio/src/ui/Icons';
import { CmsConnections } from '../../../vendor/webstudio/src/features/cmsConnections/CmsConnections';

export function CmsConnectionsDialog(props: { readonly onClose: () => void }) {
  const translate = useTranslate();
  return (
    <Popup className="modal cms-connections-dialog" label={translate('cmsConnections.title')} onClose={props.onClose} dismissible={true}>
      {({ close }) => (
        <>
          <div className="modal-header cms-modal-header">
            <span>{translate('cmsConnections.dialog.title')}</span>
            <Button variant="ghost" data-tooltip={translate('ui.close')} aria-label={translate('ui.close')} onClick={close}>
              <CloseIcon size={12} />
            </Button>
          </div>
          <div className="modal-body">
            <CmsConnections projectPath="studio" />
          </div>
        </>
      )}
    </Popup>
  );
}
