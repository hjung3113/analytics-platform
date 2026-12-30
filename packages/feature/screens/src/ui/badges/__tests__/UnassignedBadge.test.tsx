import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UnassignedBadge } from '../UnassignedBadge';

describe('UnassignedBadge', () => {
  it('uses the Korean owner label and danger tone by default', () => {
    render(<UnassignedBadge />);

    expect(screen.getByText('담당자 없음')).toHaveClass(
      'bg-accent-danger/10',
      'text-text-danger-label',
      'in-data-selected:text-text-primary',
    );
  });

  it('accepts the reviewer label', () => {
    render(<UnassignedBadge label="검토자 없음" />);

    expect(screen.getByText('검토자 없음')).toBeInTheDocument();
  });

  it('uses a neutral tone when requested', () => {
    render(<UnassignedBadge tone="neutral" />);

    expect(screen.getByText('담당자 없음')).toHaveClass('bg-surface-canvas', 'text-text-muted');
    expect(screen.getByText('담당자 없음')).not.toHaveClass(
      'bg-accent-danger/10',
      'text-text-danger-label',
    );
  });
});
