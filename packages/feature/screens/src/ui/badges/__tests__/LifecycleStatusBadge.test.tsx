import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SurveyStatusBadge } from '../../../features/surveys/components/SurveyStatusBadge';
import { ClusterStatusBadge } from '../../../features/voc-cluster/lib/presentation';
import { SURVEY_STATUS_LABELS } from '../../../lib/copy/enum-labels';

function badgeOf(label: string): HTMLElement {
  return screen.getByText(label).closest('[data-token]') as HTMLElement;
}

// #3764 C-10: Survey (hand-made bordered pill) and Cluster (OutlineBadge) drew a different badge from
// Milestone, VOC and Triage in the same space. All lifecycle badges now share one tinted pill with a dot.
describe('lifecycle status badges share one look', () => {
  it.each([
    { status: 'draft', token: '--status-internal-todo', textClass: 'text-status-internal-todo-label', dotClass: 'bg-status-internal-todo' },
    { status: 'open', token: '--status-internal-doing', textClass: 'text-status-internal-doing-label', dotClass: 'bg-status-internal-doing' },
    { status: 'closed', token: '--text-muted', textClass: 'text-text-muted', dotClass: 'bg-text-muted' },
  ] as const)('Survey $status uses the lifecycle tint and dot', ({ status, token, textClass, dotClass }) => {
    render(<SurveyStatusBadge status={status} />);
    const badge = badgeOf(SURVEY_STATUS_LABELS[status]);
    expect(badge).toHaveAttribute('data-token', token);
    expect(badge).toHaveClass(textClass, 'bg-(--status-badge-tint)', 'h-5');
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveClass(dotClass);
  });

  it.each([
    { status: 'draft', label: '초안', token: '--status-internal-todo', dotClass: 'bg-status-internal-todo' },
    { status: 'confirmed', label: '확정', token: '--status-internal-done', dotClass: 'bg-status-internal-done' },
  ])('Cluster $status uses the lifecycle tint and dot', ({ status, label, token, dotClass }) => {
    render(<ClusterStatusBadge status={status} />);
    const badge = badgeOf(label);
    expect(badge).toHaveAttribute('data-token', token);
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveClass(dotClass);
  });
});
