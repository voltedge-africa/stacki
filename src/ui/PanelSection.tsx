// A collapsible section of a side panel: a small uppercase heading with its count and a chevron, header
// actions that appear on hover or focus, and a body of rows. Settings draws every one of its sections
// (Secrets, MCP servers, Skills, Rules, Docs) through this, so they look and fold the same; the rows and
// the empty line are the caller's. Sections are set apart by spacing, never by a border or a divider.
import type { ReactNode } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Button } from './Button';
import { ChevronDownIcon, ChevronRightIcon } from './Icons';
import './panelSection.css';

export interface PanelSectionProps {
  /** A stable name for the section, kept on the element so a request can scroll to it. */
  readonly id: string;
  readonly title: string;
  /** The Central icon of what the section holds, after the chevron; required so no section is drawn without one. */
  readonly icon: ReactNode;
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

export function PanelSection({ id, title, icon, count, open, onToggle, actions, children }: PanelSectionProps) {
  return (
    <Collapsible.Root render={<section />} className="panel-block" data-panel-section={id} aria-label={title} open={open} onOpenChange={() => onToggle()}>
      <div className="panel-block-head">
        <Collapsible.Trigger className="panel-block-toggle">
          <span className="panel-block-chevron">{open ? <ChevronDownIcon size={10} /> : <ChevronRightIcon size={10} />}</span>
          <span className="panel-block-icon" aria-hidden="true">
            {icon}
          </span>
          <span className="panel-block-title">{title}</span>
          {count > 0 && <span className="panel-block-count">{count}</span>}
        </Collapsible.Trigger>
        <div className="panel-block-actions">{actions}</div>
      </div>
      {/* A closed section's rows are not in the page at all. */}
      <Collapsible.Panel className="panel-block-body" role="tree" aria-label={title}>
        {children}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** A section header's icon button. */
export function PanelSectionAction({ label, icon, onClick }: { readonly label: string; readonly icon: ReactNode; readonly onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" data-tooltip={label} aria-label={label} onClick={onClick}>
      {icon}
    </Button>
  );
}

/** The one line a section shows when it has nothing, or a note under its rows. */
export function PanelSectionNote({ children, role }: { readonly children: ReactNode; readonly role?: 'alert' | 'status' }) {
  return (
    <div className="panel-block-note" role={role}>
      {children}
    </div>
  );
}
