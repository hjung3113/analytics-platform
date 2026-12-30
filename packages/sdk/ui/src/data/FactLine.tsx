import { cn } from '../utils/cn.js';
import type * as React from 'react';

/**
 * Classes of a line of plain facts separated by dots. Every fact carries its dot in its own left padding, and the line
 * pulls that padding out of its clipped box, so the dot of whichever fact starts a line is cut off at any width.
 * The dot is a painted shape, not text: it is never read out or copied.
 */
export const FACT_LINE_CLIP = 'overflow-x-clip';
export const FACT_LINE_PULL = '-ml-3';
export const FACT =
  'relative inline-block max-w-full pl-3 align-middle wrap-anywhere before:absolute before:left-1 before:top-[0.5lh] before:size-0.5 before:-translate-y-1/2 before:rounded-full before:bg-current';

/** One fact. The space after it is where the line may break, and it keeps the facts apart when read out. */
export function Fact({
  children, font = 'inherit', className,
}: { children: React.ReactNode; font?: 'inherit' | 'mono'; className?: string }): React.ReactElement {
  return (
    <>
      <span className={cn(FACT, font === 'mono' && 'font-mono', className)}>{children}</span>{' '}
    </>
  );
}

export function FactLine({ children, className }: { children: React.ReactNode; className?: string }): React.ReactElement {
  return (
    <div className={cn(FACT_LINE_CLIP, 'text-xs text-text-secondary', className)}>
      <div className={FACT_LINE_PULL}>{children}</div>
    </div>
  );
}
