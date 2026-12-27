import type { ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { STATUS_TONE_COLOR } from './statusTone.js';

export type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';

// Backgrounds are this badge's own; the label and dot colours come from the shared tone table.
export const STATUS_BADGE_FILL: Record<Tone, string> = {
  success: 'bg-accent-success-soft', warning: 'bg-accent-warn-soft', danger: 'bg-accent-danger-soft', neutral: 'bg-accent-neutral-soft', info: 'bg-accent-info-soft',
};

/** The only four-plus-info semantic badge vocabulary (DESIGN.md Status & Badges); never invent per-screen colors. */
export function StatusBadge({ tone, children, dot = false, variant = 'soft', className }: { tone: Tone; children: ReactNode; dot?: boolean; variant?: 'soft' | 'outline'; className?: string }) {
  return <span className={cn('t-badge inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-2 py-0.5', variant === 'outline' ? 'border border-border-subtle' : STATUS_BADGE_FILL[tone], STATUS_TONE_COLOR[tone].label, className)}>
    {dot && <span aria-hidden className={cn('size-1.5 rounded-pill', STATUS_TONE_COLOR[tone].dot)} />}
    {children}
  </span>;
}

export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-pill', STATUS_TONE_COLOR[tone].dot, className)} />;
}
