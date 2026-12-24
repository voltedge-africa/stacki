// The dialogs of the ways to start, each loaded the first time it is shown: between them they bring the syntax
// highlighter's grammars, the tools' logos and the forms, and most launches open none of them. A button that leads to
// one calls its `preload` as it is pressed, so the code is on its way while the person picks a folder.
import { lazyPanel } from '../../ui/lazyPanel';
import type { StartWizardProps } from './WelcomeWizards';

export const CloneRepositoryModal = lazyPanel(() => import('./CloneRepositoryModal'));
export const AstroCopyDialog = lazyPanel(() => import('./AstroCopyDialog'));
export const GitHubStartDialog = lazyPanel(() => import('./GitHubStartDialog'));
export const StarterWizard = lazyPanel<StartWizardProps>(() => import('./WelcomeWizards').then((module) => ({ default: module.StarterWizard })));
export const NewProjectWizard = lazyPanel<StartWizardProps>(() => import('./WelcomeWizards').then((module) => ({ default: module.NewProjectWizard })));
