import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt, warmPages } from '../test-support';

const ACTOR = '00000000-0000-4000-8000-000000000099';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const AREA = '44444444-4444-4444-8444-444444444444';
const API = '/api/features';
const ROW = {
  id: '00000000-0000-4000-8000-000000000101',
  display_id: 'VOC-QUEUE-LINK',
  title: '분류할 VOC',
  primary_managed_system_id: SYSTEM,
  analytics_area_id: AREA,
  reporter_id: '00000000-0000-4000-8000-000000000060',
  owner_user_id: ACTOR,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-10-08T00:00:00.000Z',
  updated_at: '2026-10-08T00:00:00.000Z',
  similar_count: 0,
  attachment_count: 0,
};
const DETAIL = {
  ...ROW,
  description_rich_content: { type: 'doc', content: [] },
  similar: { items: [] },
  next_actions: [],
  next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
};

beforeAll(warmPages, 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: API, onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it.each([
  { sourceTab: 'mine', destinationTab: null, requestTab: 'unassigned' },
  { sourceTab: 'all', destinationTab: null, requestTab: 'unassigned' },
  { sourceTab: 'high', destinationTab: 'high', requestTab: 'high' },
])('opens the selected Inbox VOC in Triage from tab=$sourceTab and preserves the Inbox address in history', async ({ sourceTab, destinationTab, requestTab }) => {
  const triageQueries: URLSearchParams[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), window.location.origin);
    switch (pathname) {
      case `${API}/me`:
        return Response.json({
          actor: { id: ACTOR, external_id: 'developer-1', email: 'developer@example.test', display_name: '담당자', role_level: 'developer' },
          workspace_id: '00000000-0000-4000-8000-000000000001',
        });
      case `${API}/me/permissions/check`:
        return Response.json({ state: 'approved', decision: { allow: true, via: 'managed_system_scope' } });
      case `${API}/nav/counts`:
        return Response.json({ counts: {} });
      case `${API}/vocs/${ROW.id}`:
        return Response.json(DETAIL);
      case `${API}/vocs`:
        if (searchParams.get('view') === 'triage') {
          triageQueries.push(searchParams);
          // The fixture only returns the linked record when Triage asks to pin it.
          const items = searchParams.get('pin_voc_id') === ROW.id ? [ROW] : [];
          return Response.json({ items, page: { has_more: false } });
        }
        return Response.json({ items: [ROW], page: { has_more: false } });
      default:
        return Response.json({ items: [] });
    }
  }));

  mountAt(`/flow/inbox?tab=${sourceTab}&area=${AREA}&managedSystem=${SYSTEM}`);
  fireEvent.click(await screen.findByText(ROW.display_id, undefined, LAZY_MOUNT_WAIT));
  const action = await screen.findByRole('button', { name: '분류에서 변경' }, LAZY_MOUNT_WAIT);
  expect(new URLSearchParams(window.location.search).get('focus')).toBe(ROW.id);
  const sourceAddress = window.location.pathname + window.location.search;
  fireEvent.click(action);

  expect(window.location.pathname).toBe('/flow/triage');
  const triage = new URLSearchParams(window.location.search);
  expect(triage.get('tab')).toBe(destinationTab);
  expect(Object.fromEntries(triage)).toMatchObject({ focus: ROW.id, area: AREA, managedSystem: SYSTEM });
  expect(await screen.findByText('심각도 결정', undefined, LAZY_MOUNT_WAIT)).toBeTruthy();
  expect(screen.getByRole('heading', { name: ROW.title })).toBeTruthy();
  // The list is read once, without the selected record. That record has one read of its own, in the same scope.
  const scope = { view: 'triage', tab: requestTab, managed_system_id: SYSTEM, 'filter.analytics_area': AREA };
  expect(triageQueries.map(query => Object.fromEntries(query))).toEqual([
    scope,
    { ...scope, limit: '1', pin_voc_id: ROW.id },
  ]);

  window.history.back();
  await waitFor(() => expect(window.location.pathname + window.location.search).toBe(sourceAddress));
  expect(await screen.findByRole('button', { name: '분류에서 변경' }, LAZY_MOUNT_WAIT)).toBeTruthy();
});
