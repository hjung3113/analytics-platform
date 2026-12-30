import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LinkStatusBadge } from '../LinkStatusBadge';

const CASES = [
  { status: 'active', label: '활성', dot: 'bg-status-internal-doing', filled: false },
  { status: 'detached', label: '분리됨', dot: 'bg-accent-neutral', filled: false },
  { status: 'stale', label: '오래됨', dot: 'bg-accent-warn', filled: true },
  { status: 'revoked', label: '취소됨', dot: 'bg-accent-danger', filled: true },
] as const;

describe('LinkStatusBadge', () => {
  it.each(CASES)('$status is a dot and a word, filled only when it needs attention', ({ status, label, dot, filled }) => {
    const { container } = render(<LinkStatusBadge status={status} />);
    const badge = container.firstElementChild as Element;
    expect(badge).toHaveTextContent(label);
    expect(badge.querySelector(`.${dot}`)).not.toBeNull();
    expect(/(^| )bg-/.test(badge.className)).toBe(filled);
  });

  it.each(['stale', 'revoked'] as const)('hangs exactly its own padding outside a list column (%s)', (status) => {
    const { container } = render(<LinkStatusBadge status={status} />);
    const classes = (container.firstElementChild as Element).className;
    const step = (name: string) => new RegExp(`(?:^| )${name}-([\\d.]+)(?: |$)`).exec(classes)?.[1];
    expect(step('px')).toBeDefined();
    expect(step('-ml')).toBe(step('px'));
    expect(step('-my')).toBe(step('py'));
  });
});
