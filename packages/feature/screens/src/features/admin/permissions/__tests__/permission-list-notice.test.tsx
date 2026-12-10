import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/api/types';
import { PermissionListNotice } from '../permission-list-notice';

const copy = { loading: 'Loading list', denied: 'Denied list', error: 'Failed list', empty: 'Empty list' };
const allowed = { allowed: true, pending: false, failed: false };
const pending = { isPending: true, isError: false, error: null };
const failed = { isPending: false, isError: true, error: new Error('offline') };
const ready = { isPending: false, isError: false, error: null };
const denied = { allowed: false, pending: false, failed: false };

it.each([
  [denied, pending, true, copy.denied],
  [allowed, { ...failed, error: new ApiError(403, { code: 'permission.denied', message: 'denied' }) }, true, copy.denied],
  [{ ...denied, pending: true }, ready, true, copy.loading],
  [allowed, pending, true, copy.loading],
  [{ ...denied, failed: true }, pending, true, copy.error],
  [allowed, failed, true, copy.error],
  [allowed, ready, true, copy.empty],
  [allowed, ready, false, null],
] as const)('renders only the applicable notice %#', (admin, query, empty, expected) => {
  render(<PermissionListNotice admin={admin} query={query} empty={empty} copy={copy} />);
  for (const message of Object.values(copy)) {
    if (message === expected) expect(screen.getByText(message)).toBeInTheDocument();
    else expect(screen.queryByText(message)).not.toBeInTheDocument();
  }
});

it('takes its look from layout, so a retry does not change the look (rq Q5)', () => {
  const retry = { label: 'Retry list', run: vi.fn() };
  const { rerender } = render(<PermissionListNotice layout="panel" admin={allowed} query={failed} empty copy={copy} retry={retry} />);
  expect(screen.getByRole('alert')).toHaveClass('p-6');
  expect(screen.getByRole('button', { name: 'Retry list' })).toBeInTheDocument();

  rerender(<PermissionListNotice layout="inline" admin={allowed} query={ready} empty copy={copy} />);
  const emptyMessage = screen.getByTestId('list-state-message');
  expect(emptyMessage).toContainElement(screen.getByText(copy.empty));
  expect(emptyMessage.parentElement).toHaveClass('px-5');
  rerender(<PermissionListNotice layout="inline" admin={allowed} query={failed} empty copy={copy} />);
  expect(screen.getByRole('alert')).not.toHaveClass('p-6');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
