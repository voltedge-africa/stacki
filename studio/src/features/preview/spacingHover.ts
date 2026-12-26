import { createLiveValue } from '../../../vendor/webstudio/src/ui/liveValue';
import type { SpacingHover } from '../../../vendor/webstudio/src/features/preview/PreviewOverlays';
export const spacingHover = createLiveValue<SpacingHover | undefined>(undefined);
