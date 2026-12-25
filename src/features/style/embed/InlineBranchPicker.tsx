// Which branch of a style attribute written as code is edited: the CSS code section's header picker. Apart from the
// section itself (InlineBranchEditor.tsx), which holds a code editor and is fetched only when shown.
import { useTranslate, useTranslateRef } from '../../../lib/i18n/useTranslate';
import type { ReactNode } from 'react';
import Dropdown from '../../../ui/Dropdown';
import type { StyleBranch } from '../model/inlineBranches';

export interface InlineBranchView {
  readonly branches: readonly StyleBranch[];
  readonly selected: StyleBranch;
  readonly onSelect: (key: string) => void;
  readonly onCommit: (body: string) => void;
  /** `Edits Heading.astro · all instances`, when the style lives in a component. */
  readonly writesTo: string | undefined;
}

/** The branch picker, for the CSS code section's header. */
export function InlineBranchPicker({ view, busy }: { readonly view: InlineBranchView; readonly busy: boolean }): ReactNode {
  const translate = useTranslate();
  const translateRef = useTranslateRef();
  if (view.branches.length < 2) {
    return undefined;
  }
  return (
    <Dropdown
      className="embed-editor_inline-branch"
      ariaLabel={translate('styleModel.embed.branch.pickerLabel')}
      disabled={busy}
      value={view.selected.key}
      options={view.branches.map((branch) => ({
        value: branch.key,
        label: translate('styleModel.embed.branch.editing', { branch: translateRef(branch.labelRef) }),
      }))}
      onChange={view.onSelect}
    />
  );
}
