import { createRoot } from 'react-dom/client';
import { App } from './App';
import { LocaleProvider } from '../../vendor/stacki/src/lib/i18n/LocaleProvider';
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
createRoot(root).render(
  <LocaleProvider>
    <StudioBoundary>
      <App />
      <GlobalTooltip />
    </StudioBoundary>
  </LocaleProvider>,
);
