import type * as React from 'react';
import { cn } from '../utils/cn.js';

export type StatusBadgeAppearance =
  | 'reporter'
  | 'task'
  | 'severity'
  | 'compact'
  | 'compact-identity'
  | 'compact-outline'
  | 'link';
export type StatusBadgeTone =
  | 'success'
  | 'warning'
  | 'muted'
  | 'danger'
  | 'internal-todo'
  | 'internal-doing'
  | 'internal-done';

export interface StatusBadgeFrameProps {
  appearance: StatusBadgeAppearance;
  ariaLabel?: string;
  tone?: StatusBadgeTone;
  children: React.ReactNode;
  indicator?: React.ReactNode;
  dot?: boolean;
  textClassName?: string;
  tintClassName?: string;
  className?: string;
  style?: React.CSSProperties;
  token?: string;
}

const APPEARANCE_CLASS: Record<StatusBadgeAppearance, string> = {
  reporter: 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
  task: 'inline-flex items-center gap-1 rounded-sm px-2.5 py-0.5 text-xs font-semibold',
  severity: 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold',
  compact: 'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium',
  'compact-identity':
    'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium leading-none tracking-kind-label shadow-subtle text-text-secondary',
  'compact-outline':
    'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium leading-none tracking-kind-label shadow-subtle text-text-muted',
  link: 'inline-flex h-5 items-center rounded px-1.5 text-tiny font-medium leading-none',
};

const TONE_STYLE: Record<StatusBadgeTone, { text: string; tint: string; token: string; dot: string }> = {
  success: {
    text: 'text-text-success-label',
    token: '--text-success',
    dot: 'bg-accent-success',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-success)/0.12)]',
  },
  warning: {
    text: 'text-text-warning-label',
    token: '--text-warning',
    dot: 'bg-text-warning',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-warning)/0.12)]',
  },
  muted: {
    text: 'text-text-secondary',
    token: '--text-muted',
    dot: 'bg-text-muted',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-muted)/0.12)]',
  },
  danger: {
    text: 'text-text-danger-label',
    token: '--text-danger',
    dot: 'bg-accent-danger',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-danger)/0.12)]',
  },
  'internal-todo': {
    text: 'text-status-internal-todo-label',
    tint: 'bg-status-internal-todo/12',
    token: '--status-internal-todo',
    dot: 'bg-status-internal-todo',
  },
  'internal-doing': {
    text: 'text-status-internal-doing-label',
    tint: 'bg-status-internal-doing/12',
    token: '--status-internal-doing',
    dot: 'bg-status-internal-doing',
  },
  'internal-done': {
    text: 'text-status-internal-done-label',
    tint: 'bg-status-internal-done/12',
    token: '--status-internal-done',
    dot: 'bg-status-internal-done',
  },
};

/** Shared status badge geometry with caller-owned state maps and tone colors. */
export function StatusBadgeFrame({
  appearance,
  ariaLabel,
  tone,
  children,
  indicator,
  dot = false,
  textClassName,
  tintClassName,
  className,
  style,
  token,
}: StatusBadgeFrameProps) {
  const toneStyle = tone !== undefined ? TONE_STYLE[tone] : undefined;
  const dotTone = dot && indicator === undefined ? toneStyle : undefined;
  // The dot's tone token tints the badge only when the caller supplies neither a token nor its own tint class.
  const tintToken = token ?? (tintClassName === undefined ? dotTone?.token : undefined);
  const dataToken = tintToken;
  const usesTokenTint = tone !== undefined && tintToken !== undefined;
  const tintStyle = usesTokenTint
    ? ({
        ...(style ?? {}),
        '--status-badge-tint': `rgb(var(${tintToken}) / 0.12)`,
      } as React.CSSProperties)
    : style;

  return (
    <span
      role={ariaLabel === undefined ? undefined : 'img'}
      aria-label={ariaLabel}
      className={cn(
        APPEARANCE_CLASS[appearance],
        textClassName ?? toneStyle?.text,
        usesTokenTint ? 'bg-(--status-badge-tint)' : (tintClassName ?? toneStyle?.tint),
        className,
      )}
      {...(tintStyle !== undefined ? { style: tintStyle } : {})}
      {...(dataToken !== undefined ? { 'data-token': dataToken } : {})}
    >
      {dotTone ? (
        <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-(--radius-pill) ${dotTone.dot}`} />
      ) : indicator}
      {children}
    </span>
  );
}
