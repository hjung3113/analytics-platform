import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SurveyStatusBadge } from '../SurveyStatusBadge';

describe('SurveyStatusBadge', () => {
  it.each([
    { status: 'draft', label: '초안', token: '--status-internal-todo', dotClass: 'bg-status-internal-todo' },
    { status: 'open', label: '진행 중', token: '--status-internal-doing', dotClass: 'bg-status-internal-doing' },
    { status: 'closed', label: '종료됨', token: '--text-muted', dotClass: 'bg-accent-neutral' },
  ] as const)('uses the status tone and dot for $status', ({ status, label, token, dotClass }) => {
    render(<SurveyStatusBadge status={status} />);
    const badge = screen.getByText(label);
    expect.soft(badge).toHaveAttribute('data-token', token);
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveClass(dotClass);
  });
});
