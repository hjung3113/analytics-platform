import { cn } from '@ap/ui';
import type * as React from 'react';
import { managedSystemMarkColor } from './managed-system-mark.js';

export interface ManagedSystemMarkProps {
  label: string;
  color: string;
  size: 16 | 18 | 22 | 28;
  fontSize?: string;
  className?: string;
  token?: string;
}

const SIZE_CLASS: Record<ManagedSystemMarkProps['size'], string> = {
  16: 'size-4 rounded-sm text-(length:--managed-system-mark-font-size)',
  18: 'size-4.5 rounded text-tiny',
  22: 'size-5.5 rounded-md text-tiny',
  28: 'size-7 rounded-md text-tiny',
};

const LIGHT_FILLS = new Set(['power-bi', 'looker', 'metabase'].map(managedSystemMarkColor));

/** Compact square identity mark for a Managed System. */
export function ManagedSystemMark({
  label,
  color,
  size,
  fontSize,
  className,
  token,
}: ManagedSystemMarkProps) {
  const style = {
    '--managed-system-mark-color': color,
    '--managed-system-mark-font-size': fontSize,
  } as React.CSSProperties;

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center bg-(--managed-system-mark-color) font-semibold',
        LIGHT_FILLS.has(color) ? 'text-entity-icon-foreground-dark' : 'text-white',
        SIZE_CLASS[size],
        className,
      )}
      style={style}
      {...(token !== undefined ? { 'data-token': token } : {})}
    >
      {label}
    </span>
  );
}
