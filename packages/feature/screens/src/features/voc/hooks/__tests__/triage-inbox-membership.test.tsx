import { useTriageOwnWrites } from '../useTriageOwnWrites';
import { type VocListItem, vocListItemSchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useTriageCommand } from '../useTriageCommand';
import { useVocListPages } from '../useVocListPages';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const TEAM = '00000000-0000-4000-8000-000000000003';
const SYSTEM = '00000000-0000-4000-8000-000000000004';
const FIRST = '00000000-0000-4000-8000-000000000011';
const SECOND = '00000000-0000-4000-8000-000000000012';
const TARGET = '00000000-0000-4000-8000-000000000013';
const BEFORE = '2026-05-01T00:00:00.000Z';
const AFTER = '2026-05-01T00:01:00.000Z';

function row(id: string, ownerUserId: string | null, ownerTeamId: string | null): VocListItem {
  return vocListItemSchema.parse({
    id, display_id: id, title: 'VOC', primary_managed_system_id: SYSTEM,
    analytics_area_id: null, reporter_id: OTHER, owner_user_id: ownerUserId,
    owner_team_id: ownerTeamId, severity: 'high', reporter_facing_status: 'received',
    triage_state: 'untriaged', review_postponed_at: null, source_context: 'direct_use',
    created_at: BEFORE, updated_at: BEFORE, similar_count: 0, attachment_count: 0,
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('Triage changes to a warm Inbox Mine queue', () => {
  it.each([
    { case: 'assignment to a team', action: 'commit', active: false, priorUser: ME, nextUser: null, nextTeam: TEAM },
    { case: 'assignment to an Actor', action: 'commit', active: true, priorUser: OTHER, nextUser: ME, nextTeam: null },
    { case: 'undo team assignment', action: 'undo', active: false, priorUser: ME, nextUser: null, nextTeam: TEAM },
    { case: 'undo actor assignment', action: 'undo', active: true, priorUser: OTHER, nextUser: ME, nextTeam: null },
  ])('refreshes membership and cursors after $case', async ({ action, active, priorUser, nextUser, nextTeam }) => {
    const voc = row(TARGET, priorUser, null);
    let current = voc;
    let releaseList = () => {};
    const listGate = new Promise<void>(resolve => { releaseList = resolve; });
    let holdList = false;
    const reads: Array<string | null> = [];
    const writes: Array<{ ifMatch: string | null; key: string | null; owner: string | null; team: string | null }> = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === `/vocs/${TARGET}` && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as {
          owner_user_id: string | null; owner_team_id: string | null;
        };
        const headers = new Headers(init.headers);
        writes.push({
          ifMatch: headers.get('if-match'), key: headers.get('idempotency-key'),
          owner: body.owner_user_id, team: body.owner_team_id,
        });
        current = { ...current, owner_user_id: body.owner_user_id, owner_team_id: body.owner_team_id, updated_at: AFTER };
        return json(current);
      }
      expect(url.pathname).toBe('/vocs');
      expect(url.searchParams.get('view')).toBe('inbox');
      expect(url.searchParams.get('tab')).toBe('mine');
      const cursor = url.searchParams.get('cursor');
      reads.push(cursor);
      if (holdList) await listGate;
      if (cursor === null) {
        return json({
          items: [row(FIRST, ME, null)],
          page: { has_more: true, cursor: holdList ? 'fresh-cursor' : 'warm-cursor' },
        });
      }
      return json({
        items: [row(SECOND, ME, null), ...(current.owner_user_id === ME ? [current] : [])],
        page: { has_more: false },
      });
    });

    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const restored = vi.fn();
    const command = renderHook(() => useTriageCommand({ ownWrites: useTriageOwnWrites(), voc, onOptimisticRestore: restored }), { wrapper });
    const openMine = () => renderHook(() => useVocListPages({ view: 'inbox', tab: 'mine' }), { wrapper });
    const commit = async () => {
      await act(async () => {
        command.result.current.commit({
          kind: 'confirm', vocId: TARGET, ifMatch: BEFORE,
          severity: 'high', ownerUserId: nextUser, ownerTeamId: nextTeam, analyticsAreaId: null,
        });
      });
      await waitFor(() => expect(command.result.current.isSubmitting).toBe(false));
    };

    if (action === 'undo') await commit();
    let mine = openMine();
    const ids = () => mine.result.current.data?.pages.flatMap(page => page.items.map(item => item.id));
    await waitFor(() => expect(mine.result.current.hasNextPage).toBe(true));
    await act(async () => { await mine.result.current.fetchNextPage(); });
    const warmHasTarget = (action === 'undo' ? nextUser : priorUser) === ME;
    await waitFor(() => expect(ids()).toEqual([FIRST, SECOND, ...(warmHasTarget ? [TARGET] : [])]));
    expect(reads).toEqual([null, 'warm-cursor']);
    if (!active) mine.unmount();

    holdList = true;
    try {
      if (action === 'undo') {
        await act(async () => { command.result.current.undoLast(); });
        await waitFor(() => expect(restored).toHaveBeenCalledWith(TARGET));
      } else {
        await commit();
      }
      if (!active) {
        mine = openMine();
        expect(ids()).toBeUndefined();
      }
      await waitFor(() => expect(reads).toEqual([null, 'warm-cursor', null]));
      await waitFor(() => expect(mine.result.current.isFetching).toBe(true));
      expect(ids()).toBeUndefined();
      expect(mine.result.current.isPending).toBe(true);
      expect(mine.result.current.hasNextPage).toBe(false);
    } finally {
      await act(async () => { releaseList(); });
    }

    await waitFor(() => expect(ids()).toEqual([FIRST]));
    expect(mine.result.current.hasNextPage).toBe(true);
    await act(async () => { await mine.result.current.fetchNextPage(); });
    await waitFor(() => expect(ids()).toEqual([FIRST, SECOND, ...(!warmHasTarget ? [TARGET] : [])]));
    expect(reads).toEqual([null, 'warm-cursor', null, 'fresh-cursor']);
    expect(mine.result.current.hasNextPage).toBe(false);
    expect(writes.map(({ ifMatch, owner, team }) => ({ ifMatch, owner, team }))).toEqual([
      { ifMatch: BEFORE, owner: nextUser, team: nextTeam },
      ...(action === 'undo' ? [{ ifMatch: AFTER, owner: priorUser, team: null }] : []),
    ]);
    expect(writes.every(({ key }) => Boolean(key))).toBe(true);
    expect(new Set(writes.map(({ key }) => key)).size).toBe(writes.length);
  });
});
