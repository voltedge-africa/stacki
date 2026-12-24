// The panels, dialogs and covers the project window loads lazily, each the first time it is shown, so opening a project
// evaluates the shell, the Navigator and the canvas and nothing else (docs/startup.md). A chunk comes off this computer's
// own disk or server in milliseconds, so none is fetched ahead: what nobody opens is never parsed.
//
// Add a panel here rather than importing it from the shell: one static import anywhere puts its whole code back into the
// shell's chunk (`node scripts/reports/clientWeight.mts --why <file>` names it).

import type { ComponentProps } from 'react';
import { lazyPanel } from '../ui/lazyPanel';
import type { SanitySiteBrowserProps, SanitySiteRowProps } from '../features/cms/sanitySite/SanitySiteSource';
import type { AppsTab as AppsTabComponent } from './shell/DesktopAppsTab';
import type {
  CodeTabEditor as CodeTabEditorComponent,
  CodeWindowEditor as CodeWindowEditorComponent,
  PageSourceEditor as PageSourceEditorComponent,
} from './shell/DesktopCode';
import type { ConnectSanity as ConnectSanityComponent } from '../features/cmsConnections/ConnectSanity';
import type { DesktopInsertSearch as DesktopInsertSearchComponent } from './shell/DesktopInsertSearch';
import type { DesktopPageSettings as DesktopPageSettingsComponent } from './shell/PageSettingsDesktop';
import type { DesignModeHost as DesignModeHostComponent } from './designMode/DesignModeHost';
import type { FilesEditor as FilesEditorComponent, FilesTab as FilesTabComponent } from './shell/DesktopFilesPanes';
import type { DesktopFramePopup as DesktopFramePopupComponent } from './shell/DesktopFramePopup';
import type { ImagePropFields as ImagePropFieldsComponent } from '../features/props/ImagePropFields';
import type { MemberField as MemberFieldComponent } from './shell/AiMemberPropField';
import type { PinOverlay as PinOverlayComponent } from '../features/ai/pins/PinOverlay';
import type { PublishRepositorySetup as PublishRepositorySetupComponent } from '../features/git/PublishRepositorySetup';
import type { PublishStatus as PublishStatusComponent } from '../features/publishing/PublishStatus';
import type { RemoteCmsView as RemoteCmsViewComponent } from '../features/cms/RemoteCmsView';

// Everything that can draw a field of CSS installs the chips such fields draw first (shell/cssChips.ts).
const withCssChips = <Module>(load: () => Promise<Module>): Promise<Module> => import('./shell/cssChips').then(load);

// Each optional editor owns its loading boundary so opening it keeps the
// canvas and neighboring panels visible and interactive.
export const PropsPanel = lazyPanel(() => withCssChips(() => import('../features/props/PropsPanel')));
export const ImagePropFields = lazyPanel<ComponentProps<typeof ImagePropFieldsComponent>>(() =>
  withCssChips(() => import('../features/props/ImagePropFields')).then((module) => ({ default: module.ImagePropFields })),
);
/** One prop's field, lent to the AI composer's component chips (shell/aiMemberField.ts). */
export const MemberPropField = lazyPanel<ComponentProps<typeof MemberFieldComponent>>(() =>
  withCssChips(() => import('./shell/AiMemberPropField')).then((module) => ({ default: module.MemberField })),
);
export const DesktopPageSettings = lazyPanel<ComponentProps<typeof DesktopPageSettingsComponent>>(() =>
  withCssChips(() => import('./shell/PageSettingsDesktop')).then((module) => ({ default: module.DesktopPageSettings })),
);
export const StylePanel = lazyPanel(() => import('../features/style/StylePanel'));
export const CodeWindowEditor = lazyPanel<ComponentProps<typeof CodeWindowEditorComponent>>(() =>
  import('./shell/DesktopCode').then((module) => ({ default: module.CodeWindowEditor })),
);
export const CodeTabEditor = lazyPanel<ComponentProps<typeof CodeTabEditorComponent>>(() =>
  import('./shell/DesktopCode').then((module) => ({ default: module.CodeTabEditor })),
);
export const PageSourceEditor = lazyPanel<ComponentProps<typeof PageSourceEditorComponent>>(() =>
  import('./shell/DesktopCode').then((module) => ({ default: module.PageSourceEditor })),
);
export const PagesPanel = lazyPanel(() => import('../features/pages/PagesPanel'));
export const PalettePanel = lazyPanel(() => import('../features/palette/PalettePanel'));
export const AddElementsPanel = lazyPanel(() => import('../features/palette/AddElementsPanel'));
export const DesktopInsertSearch = lazyPanel<ComponentProps<typeof DesktopInsertSearchComponent>>(() =>
  import('./shell/DesktopInsertSearch').then((module) => ({ default: module.DesktopInsertSearch })),
);
export const ComponentPropertiesPanel = lazyPanel(() => withCssChips(() => import('../features/componentProperties/ComponentPropertiesPanel')));
export const AssetsPanel = lazyPanel(() => import('../features/assets/AssetsPanel'));
export const HistoryPanel = lazyPanel(() => import('../features/history/HistoryPanel'));
export const AppsTab = lazyPanel<ComponentProps<typeof AppsTabComponent>>(() =>
  import('./shell/DesktopAppsTab').then((module) => ({ default: module.AppsTab })),
);
export const FilesTab = lazyPanel<ComponentProps<typeof FilesTabComponent>>(() =>
  import('./shell/DesktopFilesPanes').then((module) => ({ default: module.FilesTab })),
);
export const FilesEditor = lazyPanel<ComponentProps<typeof FilesEditorComponent>>(() =>
  import('./shell/DesktopFilesPanes').then((module) => ({ default: module.FilesEditor })),
);
export const CmsPanel = lazyPanel(() => import('../features/cms/CmsPanel'));
export const CmsView = lazyPanel(() => import('../features/cms/CmsView'));
export const CmsFileFields = lazyPanel(() => import('../features/cms/CmsFileFields'));
export const RemoteCmsView = lazyPanel<ComponentProps<typeof RemoteCmsViewComponent>>(() =>
  withCssChips(() => import('../features/cms/RemoteCmsView')).then((module) => ({ default: module.RemoteCmsView })),
);
export const ConnectSanity = lazyPanel<ComponentProps<typeof ConnectSanityComponent>>(() =>
  import('../features/cmsConnections/ConnectSanity').then((module) => ({ default: module.ConnectSanity })),
);
export const ContentView = lazyPanel(() => import('../features/content/ContentView'));
export const VariablesPanel = lazyPanel(() => import('../features/variables/VariablesPanel'));
export const VariablesView = lazyPanel(() => import('../features/variables/VariablesView'));
export const SelectorsPanel = lazyPanel(() => import('../features/selectors/SelectorsPanel'));
export const InstructionsView = lazyPanel(() => import('./shell/InstructionsDocument'));
export const AuditsPanel = lazyPanel(() => import('../features/audits/AuditsPanel'));
// The Settings panel is composed in the app layer, because it draws sections of features that may not import each other.
export const ProjectSettingsPanel = lazyPanel(() => import('./shell/DesktopSettings'));
export const AiPanel = lazyPanel(() => import('../features/ai/AiPanel'));
// A site's Sanity before it is connected, drawn inside the CMS panel (Desktop only): its row, and the list it opens.
// One chunk with the CMS panel's own Sanity icons, never in the shell's first paint.
export const SanitySiteRow = lazyPanel<SanitySiteRowProps>(() =>
  import('../features/cms/sanitySite/SanitySiteSource').then((module) => ({ default: module.SanitySiteRow })),
);
export const SanitySiteBrowser = lazyPanel<SanitySiteBrowserProps>(() =>
  import('../features/cms/sanitySite/SanitySiteSource').then((module) => ({ default: module.SanitySiteBrowser })),
);

// What a mode or an action of the shell draws, loaded the first time it is on.
export const PinOverlay = lazyPanel<ComponentProps<typeof PinOverlayComponent>>(() =>
  import('../features/ai/pins/PinOverlay').then((module) => ({ default: module.PinOverlay })),
);
export const PinBar = lazyPanel<object>(() => import('../features/ai/pins/PinBar').then((module) => ({ default: module.PinBar })));
export const DesignModeHost = lazyPanel<ComponentProps<typeof DesignModeHostComponent>>(() =>
  import('./designMode/DesignModeHost').then((module) => ({ default: module.DesignModeHost })),
);
export const PublishStatus = lazyPanel<ComponentProps<typeof PublishStatusComponent>>(() =>
  import('../features/publishing/PublishStatus').then((module) => ({ default: module.PublishStatus })),
);
export const MergeConflictModal = lazyPanel(() => import('../features/git/MergeConflictModal'));
export const PublishRepositorySetup = lazyPanel<ComponentProps<typeof PublishRepositorySetupComponent>>(() =>
  import('../features/git/PublishRepositorySetup').then((module) => ({ default: module.PublishRepositorySetup })),
);
export const DesktopFramePopup = lazyPanel<ComponentProps<typeof DesktopFramePopupComponent>>(() =>
  import('./shell/DesktopFramePopup').then((module) => ({ default: module.DesktopFramePopup })),
);
export const PropertySettingsDialog = lazyPanel(() => withCssChips(() => import('../features/componentProperties/PropertySettingsDialog')));
