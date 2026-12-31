// #5131: the Add VOC dialog's candidate rows carry no list-row marker, so after the last page of candidates only the
// paging control itself can hold focus. With focus it stays there, unavailable, until focus leaves it; without focus it
// leaves at once.
import { fromConfirmed } from '../../../../../lib/query/use-read';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const peers = vi.hoisted(() => {
  // react-query hands back a stable data object; the mock must too.
  const data = {
    pages: [{
      candidates: [{
        voc_id: '60000000-0000-0000-0000-000000000006',
        display_id: 'VOC-1006',
        title: '결제 실패',
        severity: 'high',
        reporter_facing_status: 'received',
      }],
      page: { has_more: true },
    }],
  };
  return { data, hasNextPage: true };
});

vi.mock('../../../hooks/useAddClusterMember', () => ({
  useAddClusterMember: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('../../../hooks/useCandidatePeers', () => ({
  useCandidatePeers: () => ({
    shown: peers.data,
    confirmed: peers.data,
    isPending: false,
    isFetching: false,
    failed: false,
    rereadFailed: false,
    refetch: vi.fn(),
    hasNextPage: peers.hasNextPage,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: vi.fn(),
  }),
}));

import { AddVocModal } from '../AddVocModal.js';

const candidateId = '60000000-0000-0000-0000-000000000006';

describe('AddVocModal paging control (#5131)', () => {
  beforeEach(() => {
    peers.hasNextPage = true;
  });

  it.each([
    ['with', true],
    ['without', false],
  ])('keeps the paging control after the last candidate page only while it has focus (%s focus)', (_label, focused) => {
    const props = { open: true, clusterId: 'cluster-1', writeTarget: fromConfirmed({}, () => 'cluster-1'), onClose: vi.fn() };
    const { rerender } = render(<AddVocModal {...props} />);
    const more = screen.getByRole('button', { name: '더 불러오기' });
    if (focused) more.focus();

    peers.hasNextPage = false;
    rerender(<AddVocModal {...props} />);

    const done = screen.queryByRole('button', { name: '더 불러오기' });
    if (focused) {
      expect(done === more).toBe(true);
      expect(done).toHaveAttribute('aria-disabled', 'true');
      expect(document.activeElement === done).toBe(true);
      expect(document.activeElement === screen.getByTestId(`add-voc-add-${candidateId}`)).toBe(false);
      act(() => { more.blur(); });
      expect(more.isConnected).toBe(false);
    } else {
      expect(done === null).toBe(true);
      expect(more.isConnected).toBe(false);
    }
  });

  it('does not keep the place of a finished pager for another search', async () => {
    const props = { open: true, clusterId: 'cluster-1', writeTarget: fromConfirmed({}, () => 'cluster-1'), onClose: vi.fn() };
    const { rerender } = render(<AddVocModal {...props} />);
    const place = () => screen.getByTestId('add-voc-modal').querySelector('div[aria-hidden="true"]');
    screen.getByRole('button', { name: '더 불러오기' }).focus();
    peers.hasNextPage = false;
    rerender(<AddVocModal {...props} />);
    const search = screen.getByRole('searchbox');
    act(() => { search.focus(); });
    expect(place()).not.toBeNull();

    fireEvent.change(search, { target: { value: '없는 제목' } });

    await waitFor(() => expect(place()).toBeNull());
    expect(search).toHaveFocus();
  });
});
