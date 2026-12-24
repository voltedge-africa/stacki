// The app's one-line field: Base UI's input, drawn by the app's own stylesheet (controls.css), so a field joins Base UI's Field (label,
// description, error) wherever one is put around it. It takes every attribute an `<input>` does. A checkbox, a radio, a file picker and
// a many-line text are other controls: CheckBox, controls.css and AutoTextarea.
import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { Input as BaseInput } from '@base-ui/react/input';

export type InputProps = ComponentPropsWithoutRef<'input'>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(props, ref) {
  // The ref goes on the element itself, which is an input; Base UI types its own as any element.
  return <BaseInput data-slot="input" {...props} render={<input ref={ref} />} />;
});
