// The app's on/off switch: Base UI's switch behaviour on a button with the switch
// role, its state in aria-checked, drawn by the app's own stylesheet. One component so every switch hovers, focuses and disables the
// same way (switch.css). SwitchRow puts its visible label beside it, the way
// Settings' role toggles lay a switch out: the label first, the switch at the end.
import type { RefCallback } from 'react';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import './switch.css';

const keepInside = (event: Event): void => event.stopPropagation();

/**
 * For the hidden input Base UI keeps beside a switch or a checkbox. It fires its own `input` and `change`, which bubble out to
 * whatever holds the control: an app listening to `<webstudio-switch>` heard every toggle twice, once from the element and once from
 * this input. The control reports a toggle through `onToggle` alone, so the input's events stop here. (React hears a checkbox by
 * its click, so Base UI still learns of the change.)
 */
export const quietInput: RefCallback<HTMLInputElement> = (input) => {
  // Adding the same listener again does nothing, and it goes with the element.
  input?.addEventListener('input', keepInside);
  input?.addEventListener('change', keepInside);
};

export interface SwitchProps {
  /** The accessible name; a visible label beside the switch says the same. */
  readonly label: string;
  readonly checked: boolean;
  /** Some of what the switch covers is on and some is off (a group switch); it reads as neither on nor off. */
  readonly mixed?: boolean;
  readonly disabled?: boolean;
  /** The id of the text that describes the setting, read after the name. */
  readonly describedBy?: string;
  readonly onToggle: () => void;
}

export function Switch(props: SwitchProps) {
  return (
    <BaseSwitch.Root
      data-slot="switch"
      inputRef={quietInput}
      className="ui-switch"
      nativeButton
      render={<button type="button" />}
      aria-label={props.label}
      // Base UI's switch knows on and off only; "mixed" is the app's own, for a group switch.
      aria-checked={props.mixed === true ? 'mixed' : props.checked}
      aria-describedby={props.describedBy}
      checked={props.checked}
      disabled={props.disabled ?? false}
      onCheckedChange={() => props.onToggle()}
    >
      <BaseSwitch.Thumb data-slot="switch-thumb" className="ui-switch-thumb" aria-hidden="true" />
    </BaseSwitch.Root>
  );
}

/**
 * A switch with its label shown: the label first, the switch at the end of the
 * row. The whole row is a `<label>`, so a click on the text toggles the switch,
 * and the switch keeps its own accessible name. The app UI kit's
 * `<webstudio-switch label>` draws this.
 */
export function SwitchRow(props: SwitchProps) {
  return (
    <label className="ui-switch-row">
      <span className="ui-switch-row-label">{props.label}</span>
      <Switch {...props} />
    </label>
  );
}
