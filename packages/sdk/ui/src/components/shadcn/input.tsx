import * as React from 'react';
import { cn } from '../../utils/cn.js';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** `toolbar` (ADR-0037 amendment, #1217 D9): the 32px, `surface-sunken`, 13px field that sits in a table toolbar beside the 32px buttons. Default keeps the 40px field. The native numeric `size` attribute stays `size` and is forwarded as before. */
  inputSize?: 'default' | 'toolbar';
  /** Machine-readable values can opt into monospace; ordinary text keeps the default font. */
  inputFont?: 'default' | 'mono';
  /** Show the placeholder only below the nearest container's `xl` breakpoint (36rem). Keep an accessible label at every width. */
  compactPlaceholder?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, inputSize = 'default', inputFont = 'default', compactPlaceholder, ...props }, ref) => {
    return (
      <input
        type={type}
        data-size={inputSize === 'toolbar' ? 'toolbar' : undefined}
        className={cn(
          'flex w-full rounded-md border border-border-control text-text-primary placeholder:text-text-muted aria-invalid:border-accent-danger',
          inputSize === 'toolbar' ? 'h-8 bg-surface-sunken px-2.5 py-0 text-sm' : 'h-10 bg-surface-field px-3 py-2 text-sm',
          inputFont === 'mono' && 'font-mono',
          compactPlaceholder && '@max-xl:px-1 @max-xl:placeholder:text-xs @max-xl:placeholder:text-text-secondary @xl:placeholder:opacity-0',
          'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2',
          'disabled:cursor-not-allowed disabled:opacity-50',
          'file:border-0 file:bg-transparent file:text-sm file:font-medium',
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Input.displayName = 'Input';
