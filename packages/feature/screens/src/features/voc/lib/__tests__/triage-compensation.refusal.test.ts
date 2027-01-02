import { QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/api/types';
import { vocDetailQueryOptions } from '../../../../lib/cross-system/useVocDetail';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { jsonResponse } from '../../../../test/json-response';
import { runTriageCompensation } from '../triage-compensation';
import type { TriageSnapshot } from '../triage-types';

const ID = '00000000-0000-4000-8000-000000000021';
const SENT = '2026-05-01T00:00:00.000Z';
const FRESH = '2026-05-02T12:00:00.000Z';
const detail = (updated_at: string) => ({
  id: ID, display_id: 'VOC-21', title: '되돌릴 VOC', reporter_facing_status: 'received', severity: null, owner_user_id: null, owner_team_id: null,
  analytics_area_id: null, primary_managed_system_id: '00000000-0000-4000-8000-000000000099', reporter_id: '00000000-0000-4000-8000-000000000010',
  triage_state: 'triaged', source_context: 'direct_use', created_at: SENT, updated_at, similar_count: 0, review_postponed_at: null,
  attachment_count: 0, description_rich_content: null, next_actions: [], next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null }, conversation_timeline: [], conversation_page: { has_more: false },
  permission_decisions: {}, attachments: [],
});
const snapshot: TriageSnapshot = {
  vocId: ID, ifMatch: SENT, severity: null, ownerUserId: null, ownerTeamId: null, analyticsAreaId: null, wasConfirm: false,
};

afterEach(() => { vi.unstubAllGlobals(); });

it.each([false, true])('undoes a triage when another list is refused while its detail is read (detail cached: %s)', async (cached) => {
  const client = createFeatureQueryClient();
  if (cached) {
    vi.stubGlobal('fetch', async () => jsonResponse(detail(SENT)));
    await client.fetchQuery(vocDetailQueryOptions(client, ID));
  }
  let answer = () => {};
  let reads = 0;
  const patches: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      patches.push(new Headers(init.headers).get('If-Match'));
      return jsonResponse({ id: ID, triage_state: 'untriaged', updated_at: FRESH });
    }
    reads++;
    return new Promise<Response>((resolve, reject) => {
      answer = () => resolve(jsonResponse(detail(FRESH)));
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  });
  let listReads = 0;
  const stop = new QueryObserver(client, { queryKey: ['shown list'], queryFn: () => ++listReads }).subscribe(() => {});
  const restore = vi.fn();
  const undo = runTriageCompensation({ queryClient: client, snapshot, output: undefined, restore });
  const outcome = undo.then(() => 'undone', (error: unknown) => error);
  await vi.waitFor(() => expect(reads).toBe(1));

  await client.fetchQuery({
    queryKey: ['refused list'],
    queryFn: () => Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'no', detail: { reason: 'no_grant' } })),
  }).catch(() => undefined);
  await vi.waitFor(() => expect(listReads).toBe(2));
  answer();

  expect(await outcome).toBe('undone');
  expect(reads).toBe(1);
  expect(patches).toEqual([FRESH]);
  expect(restore).toHaveBeenCalledExactlyOnceWith(ID);
  stop();
  client.clear();
});
