// The Settings dialog's tabs, each loaded the first time it is shown. The dialog opens on one of them, and between them
// they bring the code editors, the Style panel's pickers (New style locations draws its CSS chips) and the audits' tools.
import type { ComponentProps } from 'react';
import { lazyPanel } from '../../ui/lazyPanel';
import type { CmsConnections as CmsConnectionsComponent } from '../../features/cmsConnections/CmsConnections';
import type { AuditsSettings as AuditsSettingsComponent } from './AuditsSettings';
import type { BreakpointsSettings as BreakpointsSettingsComponent } from './BreakpointsSettings';
import type { DictationSetting as DictationSettingComponent } from './DictationSetting';
import type { FolderSettings as FolderSettingsComponent } from './FolderSettings';
import type { InstructionsSettings as InstructionsSettingsComponent } from './InstructionsSettings';
import type { RolesSettings as RolesSettingsComponent } from './RolesSettings';
import type { StyleTagSettingsPage as StyleTagSettingsPageComponent } from './StyleTagSettings';

export const StudioSetup = lazyPanel(() => import('../../features/studioSetup/StudioSetup'));
export const FolderSettings = lazyPanel<ComponentProps<typeof FolderSettingsComponent>>(() =>
  import('./FolderSettings').then((module) => ({ default: module.FolderSettings })),
);
export const InstructionsSettings = lazyPanel<ComponentProps<typeof InstructionsSettingsComponent>>(() =>
  import('./InstructionsSettings').then((module) => ({ default: module.InstructionsSettings })),
);
export const AuditsSettings = lazyPanel<ComponentProps<typeof AuditsSettingsComponent>>(() =>
  import('./AuditsSettings').then((module) => ({ default: module.AuditsSettings })),
);
export const StyleTagSettingsPage = lazyPanel<ComponentProps<typeof StyleTagSettingsPageComponent>>(() =>
  import('./StyleTagSettings').then((module) => ({ default: module.StyleTagSettingsPage })),
);
export const RolesSettings = lazyPanel<ComponentProps<typeof RolesSettingsComponent>>(() =>
  import('./RolesSettings').then((module) => ({ default: module.RolesSettings })),
);
export const DictationSetting = lazyPanel<ComponentProps<typeof DictationSettingComponent>>(() =>
  import('./DictationSetting').then((module) => ({ default: module.DictationSetting })),
);
export const CmsConnections = lazyPanel<ComponentProps<typeof CmsConnectionsComponent>>(() =>
  import('../../features/cmsConnections/CmsConnections').then((module) => ({ default: module.CmsConnections })),
);
export const BreakpointsSettings = lazyPanel<ComponentProps<typeof BreakpointsSettingsComponent>>(() =>
  import('./BreakpointsSettings').then((module) => ({ default: module.BreakpointsSettings })),
);
