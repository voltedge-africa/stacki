// The app's button: Base UI's button, drawn by the app's own stylesheet (controls.css). `variant` names what it is for: `primary`
// is the one action a surface is there for, `ghost` a quiet tool among others, `danger` one that destroys. A button that is a
// layout of its own (a card, a row, a swatch) stays a plain `<button>` with its own class.
import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { Button as BaseButton } from '@base-ui/react/button';

export const BUTTON_VARIANTS = ['primary', 'ghost', 'danger', 'plain'] as const;
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];

export interface ButtonProps extends ComponentPropsWithoutRef<'button'> {
  /** `plain` (the default) is the app's ordinary filled button. */
  readonly variant?: ButtonVariant | undefined;
}

/** Never submits a form unless it says `type="submit"`: a button added to a form by chance used to send it. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'plain', className, ...props }, ref) {
  const classes = [variant === 'plain' ? undefined : variant, className].filter((name) => name !== undefined && name !== '').join(' ');
  return <BaseButton ref={ref} data-slot="button" {...(classes === '' ? {} : { className: classes })} {...props} />;
});
