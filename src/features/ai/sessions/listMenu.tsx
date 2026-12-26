// What the "⋯" menu of the list's header holds: "New section", "Open earlier session…" (a Claude Code session started
// outside Webstudio, earlierSessions/), then the window's own controls the host offers.
// Why here too: the list's foot has the same button, but an empty list shows only its one card, so the menu is
// where a section can still be made before the first chat. The header and the list are separate components, so
// the new section's id is handed to the list through a one-value store, and the list opens its name for typing.
import { AI_LIMITS } from '../../../../shared/properties/ai/aiLimits';
import type { SectionId } from '../../../../shared/properties/ai/chatModel';
import { useTranslate } from '../../../lib/i18n/useTranslate';
import { FolderPlusIcon, HistoryIcon } from '../../../ui/Icons';
import type { MenuEntry } from '../../../ui/Menu';
import { createStore, useStoreValue } from '../../../ui/createStore';
import { useAiSelector } from '../aiStore';
import { addSection } from './chatActions';
import { isNarrowing } from './sessionsModel';

const nameRequest = createStore<SectionId | undefined>(undefined);

/** The section the menu has just made and the list has yet to open for naming. */
export function useSectionNameRequest(): SectionId | undefined {
  return useStoreValue(nameRequest);
}

export function takeSectionNameRequest(): void {
  nameRequest.set(undefined);
}

/** "Open earlier session…" opens a dialog the header draws, so the menu only asks for it. */
export interface ListMenuActions {
  readonly openEarlierSession: () => void;
}

export function useListMenuEntries(windowEntries: readonly MenuEntry[], actions: ListMenuActions): readonly MenuEntry[] {
  const translate = useTranslate();
  const sections = useAiSelector((state) => state.sections);
  const filter = useAiSelector((state) => state.filter);
  const chats = useAiSelector((state) => state.chats);
  const atLimit = sections.length >= AI_LIMITS.sectionsMax;
  // A narrowed list hides empty sections, so a new one would be made out of sight. With no chats the filter is ignored.
  const outOfSight = chats.length > 0 && isNarrowing(filter);
  const newSection: MenuEntry = {
    kind: 'item',
    id: 'new-section',
    label: translate('ai.sessions.newSection'),
    icon: <FolderPlusIcon size={14} />,
    disabled: atLimit || outOfSight,
    ...(atLimit ? { tooltip: translate('ai.sessions.sectionLimit', { count: AI_LIMITS.sectionsMax }) } : {}),
    onSelect: () => void addSection(sections, { sectionCreated: nameRequest.set }, translate),
  };
  const openEarlier: MenuEntry = {
    kind: 'item',
    id: 'open-earlier-session',
    label: translate('ai.sessions.openEarlier'),
    icon: <HistoryIcon size={14} />,
    tooltip: translate('ai.sessions.openEarlier.info'),
    onSelect: actions.openEarlierSession,
  };
  const chatEntries = [newSection, openEarlier];
  return windowEntries.length === 0 ? chatEntries : [...chatEntries, { kind: 'divider', id: 'divider-new-section' }, ...windowEntries];
}
