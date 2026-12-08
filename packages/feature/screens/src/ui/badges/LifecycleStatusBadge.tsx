import { StatusBadgeFrame } from '@ap/ui';

/** Tones a lifecycle badge (Milestone, Survey, Cluster) may use; each maps to one tint token and one dot color. */
export type LifecycleStatusTone = 'internal-todo' | 'internal-doing' | 'internal-done' | 'danger' | 'muted';

export interface LifecycleStatusBadgeProps {
  tone: LifecycleStatusTone;
  children: string;
  className?: string;
}

// Tokens are RGB channel triplets (FO ADR-0021): StatusBadgeFrame wraps the token in rgb(… / 0.12)
// for the tint and the tone supplies the AA-safe -label text. Danger has no internal-status token,
// so --text-danger is the tint and accent-danger the dot.
const TONE_META: Record<LifecycleStatusTone, { token: string; dot: string }> = {
  'internal-todo': { token: '--status-internal-todo', dot: 'bg-status-internal-todo' },
  'internal-doing': { token: '--status-internal-doing', dot: 'bg-status-internal-doing' },
  'internal-done': { token: '--status-internal-done', dot: 'bg-status-internal-done' },
  danger: { token: '--text-danger', dot: 'bg-accent-danger' },
  muted: { token: '--text-muted', dot: 'bg-text-muted' },
};

/** Compact lifecycle status badge: 20px tinted pill with a leading dot (DESIGN.md status badges, #3764 C-10). */
export function LifecycleStatusBadge({ tone, children, className }: LifecycleStatusBadgeProps) {
  const meta = TONE_META[tone];
  return (
    <StatusBadgeFrame
      appearance="compact"
      tone={tone}
      {...(className !== undefined ? { className } : {})}
      token={meta.token}
      indicator={<span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-(--radius-pill) ${meta.dot}`} />}
    >
      {children}
    </StatusBadgeFrame>
  );
}
