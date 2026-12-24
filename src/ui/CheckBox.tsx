// The app's own checkbox: Base UI's checkbox behaviour on a button, drawn by the app rather than the operating system, so it
// looks and behaves the same in every theme and window. Its box is a fill (no border): a soft fill when clear, the
// accent with a white check when ticked. A disabled box that is ticked reads as "already chosen": the accent, dimmed.
// Space and Enter toggle it, as a native checkbox; the label is the button's accessible name.
import type { ReactNode } from 'react';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { CheckIcon } from './Icons';
import { quietInput } from './Switch';
import './checkBox.css';

export function CheckBox(props: {
  readonly checked: boolean;
  readonly disabled?: boolean;
  /** The accessible name; drawn beside the box unless `children` draws the row's content instead. */
  readonly label: string;
  readonly onToggle: () => void;
  /** What the row shows beside the box; the label alone when absent. */
  readonly children?: ReactNode;
  readonly className?: string;
}) {
  return (
    <BaseCheckbox.Root
      data-slot="checkbox"
      inputRef={quietInput}
      className={`ui-check${props.className === undefined ? '' : ` ${props.className}`}`}
      nativeButton
      render={<button type="button" />}
      {...(props.children === undefined ? {} : { 'aria-label': props.label })}
      checked={props.checked}
      disabled={props.disabled === true}
      onCheckedChange={() => props.onToggle()}
      onKeyDown={(event) => {
        // Base UI swallows Enter, as a native checkbox ignores it. Here a row is a button and Enter has always toggled it.
        if (event.key === 'Enter') {
          event.preventBaseUIHandler();
        }
      }}
    >
      <span className="ui-check-box" aria-hidden="true">
        {props.checked && <CheckIcon size={10} />}
      </span>
      {props.children ?? <span className="ui-check-label">{props.label}</span>}
    </BaseCheckbox.Root>
  );
}
