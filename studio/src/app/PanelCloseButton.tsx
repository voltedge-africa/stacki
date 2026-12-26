import { Button } from '../../vendor/webstudio/src/ui/Button';
import { CloseIcon } from '../../vendor/webstudio/src/ui/Icons';

// Closes a side panel floating over the canvas in the collapsed layout (mobileEditor.ts).
// Docked panels have no close button: studio.css shows it only while the editor is collapsed.
export function PanelCloseButton({ label, close }: { readonly label: string; readonly close: () => void }) {
  return (
    <Button type="button" variant="ghost" className="panel-close" onClick={close} aria-label={label} data-tooltip={label}>
      <CloseIcon size={14} />
    </Button>
  );
}
