// useTriagePanelState.test.ts — RED tests for the triage panel dirty-state hook.
// Covers: dirty derivation on field change, reset on voc.id change.
// TDD RED: these tests are written before the implementation file exists.

import type { VocListItem } from '@ap/feature-shared';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useTriagePanelDrafts, useTriagePanelState } from '../useTriagePanelState';

const BASE_VOC: VocListItem = {
  id: '00000000-0000-0000-0000-000000000001',
  display_id: 'VOC-001',
  title: 'Test VOC',
  primary_managed_system_id: 'ms-1',
  analytics_area_id: null,
  reporter_id: 'u1',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

describe('useTriagePanelState', () => {
  it('initialises panel state from voc baseline and dirty=false', () => {
    const { result } = renderHook(() => useTriagePanelState(BASE_VOC));
    expect(result.current.panelState.severity).toBe('medium');
    expect(result.current.panelState.ownerUserId).toBeNull();
    expect(result.current.panelState.ownerTeamId).toBeNull();
    expect(result.current.panelState.analyticsAreaId).toBeNull();
    expect(result.current.baseline).toEqual(result.current.panelState);
    expect(result.current.dirty).toBe(false);
  });

  it('dirty=true when severity changed', () => {
    const { result } = renderHook(() => useTriagePanelState(BASE_VOC));
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'critical' });
    });
    expect(result.current.dirty).toBe(true);
    expect(result.current.panelState.severity).toBe('critical');
  });

  it('dirty=false when value returned to baseline', () => {
    const { result } = renderHook(() => useTriagePanelState(BASE_VOC));
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'critical' });
    });
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'medium' });
    });
    expect(result.current.dirty).toBe(false);
  });

  it('follows the latest saved value again after a picked value is set back to the saved one', () => {
    const { result, rerender } = renderHook(({ voc }) => useTriagePanelState(voc), {
      initialProps: { voc: BASE_VOC },
    });
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'critical' });
      result.current.dispatch({ type: 'set_owner', ownerUserId: 'u2', ownerTeamId: null });
    });
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'medium' });
    });

    rerender({ voc: { ...BASE_VOC, severity: 'high', owner_team_id: 't1' } });
    expect(result.current.panelState.severity).toBe('high');
    // The owner is one value: a picked user never mixes with a team saved later.
    expect(result.current.panelState).toMatchObject({ ownerUserId: 'u2', ownerTeamId: null });
  });

  it('re-initialises and clears dirty when voc.id changes', () => {
    const VOC_2: VocListItem = {
      ...BASE_VOC,
      id: '00000000-0000-0000-0000-000000000002',
      severity: 'high',
    };

    const { result, rerender } = renderHook(({ voc }) => useTriagePanelState(voc), {
      initialProps: { voc: BASE_VOC },
    });

    // Mutate state on first voc
    act(() => {
      result.current.dispatch({ type: 'set_severity', severity: 'critical' });
    });
    expect(result.current.dirty).toBe(true);

    // Switch to a different voc
    rerender({ voc: VOC_2 });
    expect(result.current.panelState.severity).toBe('high');
    expect(result.current.dirty).toBe(false);
  });

  it('retires older taken drafts on a newer take for the same VOC, including when the newer take has no draft', () => {
    const { result } = renderHook(() => useTriagePanelDrafts());
    const baseline = {
      severity: 'medium',
      ownerUserId: null,
      ownerTeamId: null,
      analyticsAreaId: null,
    };
    const token1 = {};
    const token2 = {};

    act(() => {
      result.current.pick(BASE_VOC.id, baseline, { type: 'set_severity', severity: 'critical' });
    });
    act(() => {
      result.current.take(BASE_VOC.id, token1);
    });
    expect(result.current.trackedVocIds).toEqual([BASE_VOC.id]);

    // Newer take with no kept draft still drops token1 from taken.
    act(() => {
      result.current.take(BASE_VOC.id, token2);
    });
    expect(result.current.trackedVocIds).toEqual([]);

    // Late restore of token1 gives nothing back.
    act(() => {
      result.current.restore(token1);
    });
    expect(result.current.drafts).toEqual({});
    expect(result.current.trackedVocIds).toEqual([]);
  });
});
