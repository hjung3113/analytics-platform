import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { VocListItem } from '@ap/feature-shared';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TriageInput } from '../../lib/triage-types';
import { shownRow, useTriageOwnWrites } from '../useTriageOwnWrites';

const voc: VocListItem = {
  id: 'voc-a',
  display_id: 'VOC-A',
  title: 'VOC A',
  primary_managed_system_id: 'ms-1',
  analytics_area_id: null,
  reporter_id: 'reporter-1',
  owner_user_id: null,
  owner_team_id: null,
  severity: null,
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...renderHook(() => useTriageOwnWrites(), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    }),
  };
}

describe('useTriageOwnWrites — own record and running command lifetime', () => {
  it('failed repeat-postpone drops the running look immediately and restores the original marker', () => {
    const original: VocListItem = {
      ...voc,
      updated_at: '2026-10-09T00:00:00.000Z',
      review_postponed_at: '2026-10-09T00:00:00.000Z',
    };
    const input: TriageInput = { kind: 'skip', vocId: voc.id, ifMatch: original.updated_at };
    const { result } = setup();

    act(() => result.current.begin(input, original));
    expect(shownRow(original, result.current).review_postponed_at).not.toBeNull();

    act(() => result.current.end(input));
    expect(shownRow(original, result.current).review_postponed_at).toBe(
      original.review_postponed_at,
    );
    expect(shownRow(voc, result.current).review_postponed_at).toBeNull();
  });

  it('undo clears a postponed marker until the next successful queue read', async () => {
    const postponeInput: TriageInput = { kind: 'skip', vocId: voc.id, ifMatch: voc.updated_at };
    const { result, client } = setup();

    act(() => result.current.begin(postponeInput, voc));
    const optimistic = shownRow(voc, result.current).review_postponed_at;
    act(() =>
      result.current.answer(postponeInput, {
        id: voc.id,
        triage_state: 'untriaged',
        updated_at: '2026-10-09T00:00:00.000Z',
      }),
    );
    expect(shownRow(voc, result.current).review_postponed_at).toBe(optimistic);

    // Settled undo begins, answers at a newer updated_at, and clears review_postponed_at.
    act(() => result.current.begin(postponeInput, voc, true));
    act(() =>
      result.current.end(postponeInput, {
        id: voc.id,
        triage_state: 'untriaged',
        updated_at: '2026-10-09T00:05:00.000Z',
      }),
    );
    expect(shownRow(voc, result.current).review_postponed_at).toBeNull();

    // A later server row with a newer updated_at and postponement must remain visible.
    const laterServer: VocListItem = {
      ...voc,
      updated_at: '2026-10-10T00:00:00.000Z',
      review_postponed_at: '2026-10-10T00:00:00.000Z',
    };
    await act(async () => {
      await client.fetchQuery({ queryKey: ['vocs', 'triage', 'system'], queryFn: async () => [laterServer] });
    });
    expect(shownRow(laterServer, result.current).review_postponed_at).toBe(
      '2026-10-10T00:00:00.000Z',
    );
  });

  it('keeps the read fields when the write answer contains different values', () => {
    const input: TriageInput = {
      kind: 'confirm', vocId: voc.id, ifMatch: voc.updated_at, severity: 'high',
      ownerUserId: null, ownerTeamId: null, analyticsAreaId: null,
    };
    const { result } = setup();

    act(() => result.current.begin(input, voc));
    act(() => result.current.answer(input, {
      id: voc.id, triage_state: 'triaged', severity: 'high', updated_at: '2026-10-10T00:00:00.000Z',
    }));
    expect(shownRow(voc, result.current)).toEqual(voc);
  });

});
