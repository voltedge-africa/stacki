import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { App } from './App';
import { pageAddressHost } from '../features/project/pageAddress';
import { createStudioRouter, studioHistory } from '../features/project/studioRouter';
import { LocaleProvider } from '../../vendor/stacki/src/lib/i18n/LocaleProvider';
import { WHOLE_CATALOGS } from '../../vendor/stacki/src/lib/i18n/loadCatalog';
import GlobalTooltip from '../../vendor/stacki/src/ui/GlobalTooltip';
import '../../vendor/stacki/src/app/styles.css';
import '../../vendor/stacki/src/features/style/tokens.css';
import './studio.css';
import { StudioBoundary } from './StudioBoundary';
import { watchStrayErrors } from '../../vendor/stacki/src/ui/strayErrors';
const root = document.getElementById('root');
if (!root) {
  throw new Error('Studio root is missing');
}
watchStrayErrors(window);
const router = createStudioRouter(studioHistory(pageAddressHost(), window.location.pathname), App);
createRoot(root).render(
  <LocaleProvider catalogs={WHOLE_CATALOGS}>
    <StudioBoundary>
      <RouterProvider router={router} />
      <GlobalTooltip />
    </StudioBoundary>
  </LocaleProvider>,
);
