/**
 * The one label and dot colour per status tone (DESIGN.md Status & Badges). `StatusBadge` and `StatusBadgeFrame` both read it,
 * so a tone looks the same in either badge; each badge keeps its own background (#3764 rq17 Q67).
 */
export const STATUS_TONE_COLOR = {
  success: { label: 'text-text-success-label', dot: 'bg-accent-success' },
  warning: { label: 'text-text-warning-label', dot: 'bg-accent-warn' },
  danger: { label: 'text-text-danger-label', dot: 'bg-accent-danger' },
  neutral: { label: 'text-text-secondary', dot: 'bg-accent-neutral' },
  info: { label: 'text-text-info-label', dot: 'bg-accent-primary' },
  'internal-todo': { label: 'text-status-internal-todo-label', dot: 'bg-status-internal-todo' },
  'internal-doing': { label: 'text-status-internal-doing-label', dot: 'bg-status-internal-doing' },
  'internal-done': { label: 'text-status-internal-done-label', dot: 'bg-status-internal-done' },
} as const satisfies Record<string, { label: string; dot: string }>;
