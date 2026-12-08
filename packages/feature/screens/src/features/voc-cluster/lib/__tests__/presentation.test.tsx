import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClusterStatusBadge } from '../presentation';

describe('ClusterStatusBadge', () => {
  it.each([
    { status: 'draft', label: '초안', token: '--status-internal-todo', dotClass: 'bg-status-internal-todo' },
    { status: 'confirmed', label: '확정', token: '--status-internal-done', dotClass: 'bg-status-internal-done' },
  ])('uses the status tone and dot for $status', ({ status, label, token, dotClass }) => {
    render(<ClusterStatusBadge status={status} />);
    const badge = screen.getByText(label);
    expect.soft(badge).toHaveAttribute('data-token', token);
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveClass(dotClass);
  });
});
