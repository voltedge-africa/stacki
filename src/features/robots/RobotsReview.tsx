// "Review changes" for a robots.txt made by code: the exact lines a change takes out of the route file and puts in,
// highlighted as code, before anything is written. Save writes it as one undo step; Cancel writes nothing.
import { previewOf } from '../../../shared/properties/siteSettings/changePreview';
import type { SeoPlanned } from '../../../shared/properties/seo/seoContract';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { Button } from '../../ui/Button';
import Popup from '../../ui/Popup';
import { ChangeReview } from '../../ui/settingsSource/ChangeReview';

export function RobotsReviewDialog({
  planned,
  saving,
  onCancel,
  onSave,
}: {
  readonly planned: SeoPlanned;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onSave: () => Promise<boolean>;
}) {
  const translate = useTranslate();
  const title = translate('seo.robots.review.title', { file: planned.file });
  return (
    <Popup className="modal robots-review-dialog" role="dialog" label={title} onClose={onCancel}>
      {({ close }) => (
        <>
          <div className="modal-header">{title}</div>
          <div className="modal-body robots-review-body" data-robots-review={planned.file}>
            <ChangeReview changes={[previewOf(planned.file, planned.before, planned.after)]} />
          </div>
          <div className="modal-footer">
            <button type="button" onClick={close} disabled={saving}>
              {translate('seo.cancel')}
            </button>
            <Button
              type="button"
              variant="primary"
              disabled={saving}
              onClick={() =>
                void onSave().then((written) => {
                  if (written) {
                    close();
                  }
                })
              }
            >
              {translate('seo.robots.review.save')}
            </Button>
          </div>
        </>
      )}
    </Popup>
  );
}
