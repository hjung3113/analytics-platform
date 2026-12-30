import type * as React from 'react';
import { STATUS_TONE_COLOR } from '../components/statusTone.js';
import { cn } from '../utils/cn.js';

export type StatusBadgeAppearance =
  | 'reporter'
  | 'task'
  | 'severity'
  | 'compact'
  | 'compact-identity'
  | 'compact-outline'
  | 'link'
  | 'plain';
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
  // The indicator bars hold no text, so a zero-width hidden letter gives the badge its text's baseline; without it the
  // badge sits above the label beside it.
  severity: "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold before:invisible before:-mr-1.5 before:w-0 before:self-baseline before:content-['x']",
  compact: 'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium',
  'compact-identity':
    'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium leading-none tracking-kind-label shadow-subtle text-text-secondary',
  'compact-outline':
    'inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-tiny font-medium leading-none tracking-kind-label shadow-subtle text-text-muted',
  link: 'inline-flex h-5 items-center rounded px-1.5 text-tiny font-medium leading-none',
  // A list's ordinary state: the mark carries the colour, the word reads as text, and nothing is filled.
  plain: 'inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary',
};

// Backgrounds and tint tokens are this badge's own; the label and dot colours come from the shared tone table (`muted` is its `neutral`).
const TONE_COLOR: Record<StatusBadgeTone, { label: string; dot: string }> = {
  success: STATUS_TONE_COLOR.success,
  warning: STATUS_TONE_COLOR.warning,
  muted: STATUS_TONE_COLOR.neutral,
  danger: STATUS_TONE_COLOR.danger,
  'internal-todo': STATUS_TONE_COLOR['internal-todo'],
  'internal-doing': STATUS_TONE_COLOR['internal-doing'],
  'internal-done': STATUS_TONE_COLOR['internal-done'],
};

const TONE_TINT: Record<StatusBadgeTone, { tint: string; token: string }> = {
  success: {
    token: '--text-success',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-success)/0.12)]',
  },
  warning: {
    token: '--text-warning',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-warning)/0.12)]',
  },
  muted: {
    token: '--text-muted',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-muted)/0.12)]',
  },
  danger: {
    token: '--text-danger',
    // eslint-disable-next-line shadcn/no-arbitrary-values -- status tint keeps the exact rgb alpha its #750 12% contrast ratios were measured on
    tint: 'bg-[rgb(var(--text-danger)/0.12)]',
  },
  'internal-todo': { tint: 'bg-status-internal-todo/12', token: '--status-internal-todo' },
  'internal-doing': { tint: 'bg-status-internal-doing/12', token: '--status-internal-doing' },
  'internal-done': { tint: 'bg-status-internal-done/12', token: '--status-internal-done' },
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
  const plain = appearance === 'plain';
  const toneStyle = tone !== undefined ? { ...TONE_TINT[tone], ...TONE_COLOR[tone] } : undefined;
  const dotTone = dot && indicator === undefined ? toneStyle : undefined;
  // The dot's tone token tints the badge only when the caller supplies neither a token nor its own tint class.
  const tintToken = plain ? undefined : token ?? (tintClassName === undefined ? dotTone?.token : undefined);
  const dataToken = tintToken;
  const usesTokenTint = tone !== undefined && tintToken !== undefined;
  const tintClass = usesTokenTint ? 'bg-(--status-badge-tint)' : plain ? undefined : (tintClassName ?? toneStyle?.tint);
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
        textClassName ?? (plain ? undefined : toneStyle?.label),
        tintClass,
        // The selected surface can be darker than the built-in themes when someone imports an accent.
        tintClass && 'in-data-selected:text-text-primary',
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
