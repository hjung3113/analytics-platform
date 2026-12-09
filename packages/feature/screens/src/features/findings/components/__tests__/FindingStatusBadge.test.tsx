/// <reference types="@testing-library/jest-dom" />
import { findingStatusSchema } from '@ap/feature-shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FINDING_STATUS_LABELS } from '../../../../lib/copy/enum-labels';
import { FindingStatusBadge } from '../FindingStatusBadge.js';

// rq17 Q66 (#3764): Finding status is the workflow lifecycle badge of C-10 — compact, tone dot and 12% tone tint.
const TOKEN = {
  draft: '--status-internal-todo',
  active: '--status-internal-doing',
  converted: '--status-internal-done',
  not_actionable: '--text-muted',
  archived: '--text-muted',
} as const;

describe('FindingStatusBadge', () => {
  it.each(findingStatusSchema.options)('draws %s as the compact lifecycle badge with a tone dot', (status) => {
    render(<FindingStatusBadge status={status} />);
    const badge = screen.getByTestId(`finding-status-badge-${status}`);
    expect(badge).toHaveTextContent(FINDING_STATUS_LABELS[status]);
    const frame = badge.firstElementChild;
    expect(frame).toHaveClass('h-5');
    expect(frame).toHaveAttribute('data-token', TOKEN[status]);
    expect(frame?.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});
