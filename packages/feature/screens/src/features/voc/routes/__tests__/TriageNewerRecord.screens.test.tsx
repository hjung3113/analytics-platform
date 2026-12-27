import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import type { HostNotice, HostSeam } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TriageScreen } from '../../components/triage/TriageScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const VOC_1 = '10000000-0000-4000-8000-000000000101';
const VOC_2 = '10000000-0000-4000-8000-000000000102';
const ME_ID = '10000000-0000-4000-8000-000000000099';
const OWNER_A = '10000000-0000-4000-8000-000000000201';
const OWNER_B = '10000000-0000-4000-8000-000000000202';
const AREA_1 = '10000000-0000-4000-8000-000000000301';
const AREA_2 = '10000000-0000-4000-8000-000000000302';
const AREA_3 = '10000000-0000-4000-8000-000000000303';
const WS_ID = '10000000-0000-4000-8000-000000000999';

const AT_1 = '2026-11-20T00:00:00.000Z';
const AT_2 = '2026-11-20T00:05:00.000Z';
const AT_3 = '2026-11-20T00:10:00.000Z';
const AT_4 = '2026-11-20T00:15:00.000Z';
const POSTPONED_AT = '2026-11-20T00:04:00.000Z';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const listRow = (id: string, title: string, overrides: Partial<VocListItem> = {}): VocListItem => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  primary_managed_system_id: MS_A,
  analytics_area_id: AREA_1,
  reporter_id: ME_ID,
  owner_user_id: OWNER_A,
  owner_team_id: null,
  severity: 'low',
  reporter_facing_status: 'reviewing',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: AT_1,
  updated_at: AT_1,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
  ...overrides,
});

const detailEnvelope = (
  id: string,
  title: string,
  overrides: Partial<VocListItem> & { omitReviewPostponedAt?: boolean } = {},
): VocDetailEnvelope => {
  const { omitReviewPostponedAt, ...rowOverrides } = overrides;
  const base = {
    ...listRow(id, title, rowOverrides),
    similar: { items: [] },
    description_rich_content: doc(`${title} 본문`),
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
  };
  if (omitReviewPostponedAt) {
    const { review_postponed_at: _omitted, ...withoutPostponed } = base;
    return withoutPostponed as unknown as VocDetailEnvelope;
  }
  return base as unknown as VocDetailEnvelope;
};

const flatPatchEnvelope = (
  id: string,
  title: string,
  overrides: {
    updated_at?: string;
    triage_state?: VocListItem['triage_state'];
    severity?: VocListItem['severity'];
    owner_user_id?: string | null;
    owner_team_id?: string | null;
    analytics_area_id?: string | null;
  } = {},
) => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  workspace_id: WS_ID,
  primary_managed_system_id: MS_A,
  reporter_id: ME_ID,
  title,
  description_rich_content: doc(`${title} 본문`),
  severity: overrides.severity ?? 'low',
  analytics_area_id: overrides.analytics_area_id ?? AREA_1,
  owner_user_id: overrides.owner_user_id ?? OWNER_A,
  owner_team_id: overrides.owner_team_id ?? null,
  reporter_facing_status: 'reviewing',
  triage_state: overrides.triage_state ?? 'triaged',
  source_context: 'direct_use',
  created_at: AT_1,
  updated_at: overrides.updated_at ?? AT_3,
  next_actions: [],
  next_reporter_states: { allowed: [], forbidden: {} },
  permission_decisions: {},
});

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  primary_managed_system_id: MS_A,
  reporter_facing_status: 'reviewing',
  created_at: AT_1,
  permission_decisions: {
    _self: {
      state: 'request_access',
      requestable_permission: {
        permission: 'voc.read',
        managed_system_id: MS_A,
        reason_required: false,
      },
    },
  },
});

const ACTORS = [
  { id: OWNER_A, display_name: '담당자 A', eligible: true },
  { id: OWNER_B, display_name: '담당자 B', eligible: true },
];

const AREAS = [
  {
    id: AREA_1,
    workspace_id: WS_ID,
    managed_system_id: MS_A,
    slug: 'area-a',
    name: '영역 A',
    owner_team_id: null,
    archived_at: null,
    archived_by_actor_id: null,
    created_at: AT_1,
    updated_at: AT_1,
  },
  {
    id: AREA_2,
    workspace_id: WS_ID,
    managed_system_id: MS_A,
    slug: 'area-b',
    name: '영역 B',
    owner_team_id: null,
    archived_at: null,
    archived_by_actor_id: null,
    created_at: AT_1,
    updated_at: AT_1,
  },
  {
    id: AREA_3,
    workspace_id: WS_ID,
    managed_system_id: MS_A,
    slug: 'area-c',
    name: '영역 C',
    owner_team_id: null,
    archived_at: null,
    archived_by_actor_id: null,
    created_at: AT_1,
    updated_at: AT_1,
  },
];

const SESSION = {
  actor: {
    id: ME_ID,
    external_id: 'op-1',
    email: 'op@x.test',
    display_name: '운영자',
    role_level: 'admin',
  },
  workspace_id: WS_ID,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Responder = (url: URL, init?: RequestInit) => Response | Promise<Response>;

let client: QueryClient;
let patchCalls: Array<{ id: string; body: Record<string, unknown>; ifMatch: string | null }>;
let notices: HostNotice[];

function mountTriage(initial: Record<string, string>) {
  function Harness() {
    const [search, set] = React.useState<Record<string, string>>(initial);
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => (
        <a href={to} {...rest}>
          {children}
        </a>
      ),
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => `/vocs?${new URLSearchParams(search).toString()}`,
      useTitle: () => undefined,
      notify: (notice) => {
        notices.push(notice);
        return `notice-${notices.length}`;
      },
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return (
      <FeatureScreenRoot client={client} host={host}>
        <TriageScreen />
      </FeatureScreenRoot>
    );
  }
  return render(<Harness />);
}

function installTransport(handlers: {
  triage?: Responder;
  detail?: (id: string, url: URL, init?: RequestInit) => Response | Promise<Response>;
  patch?: (
    id: string,
    body: Record<string, unknown>,
    ifMatch: string | null,
  ) => Response | Promise<Response>;
}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/me') return json(SESSION);
      if (url.pathname === '/me/permissions/check') {
        return json({ state: 'approved', decision: { allow: true } });
      }
      if (url.pathname === '/me/permissions/scope') {
        return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
      }
      if (url.pathname === '/nav/counts') return json({ counts: { 'voc.triage': 2 } });
      if (url.pathname === '/vocs') {
        if (handlers.triage) return handlers.triage(url, init);
        return json({
          items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        });
      }
      if (/^\/vocs\/[^/]+\/owner-candidates$/.test(url.pathname)) {
        return json({ actors: ACTORS });
      }
      const detailMatch = /^\/vocs\/([^/]+)$/.exec(url.pathname);
      const matchedId = detailMatch?.[1];
      if (matchedId !== undefined) {
        if (method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          const ifMatch = new Headers(init?.headers).get('if-match');
          patchCalls.push({ id: matchedId, body: parsed, ifMatch });
          if (handlers.patch) return handlers.patch(matchedId, parsed, ifMatch);
          return json(
            flatPatchEnvelope(matchedId, '첫 번째 VOC', {
              updated_at: AT_3,
              triage_state: parsed.postpone_review ? 'untriaged' : 'triaged',
            }),
          );
        }
        if (handlers.detail) return handlers.detail(matchedId, url, init);
        return json(detailEnvelope(matchedId, matchedId === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'));
      }
      if (url.pathname.endsWith('/recommendations')) {
        return json({ available: false, reason: 'provider_disabled', items: [] });
      }
      if (url.pathname.endsWith('/conversation')) {
        return json({ items: [], page: { has_more: false } });
      }
      if (url.pathname.startsWith('/actors')) return json({ actors: ACTORS });
      if (url.pathname.startsWith('/managed-systems')) {
        return json({ items: [{ id: MS_A, name: '시스템 A', slug: 'sys-a', archived_at: null }] });
      }
      if (url.pathname.startsWith('/analytics-areas')) {
        return json({ items: AREAS, total: AREAS.length });
      }
      return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
    }),
  );
}

beforeEach(() => {
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  patchCalls = [];
  notices = [];
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('triage panel follows the newer of the queue row and the detail (#4888)', () => {
  it.each(['confirm', 'finding', 'postpone'] as const)(
    '1. when detail is newer, panel shows its values and %s sends detail updated_at as If-Match',
    async (action) => {
      const olderRow = listRow(VOC_1, '오래된 제목', {
        severity: 'low',
        owner_user_id: OWNER_A,
        analytics_area_id: AREA_1,
        updated_at: AT_1,
      });
      const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
        severity: 'high',
        owner_user_id: OWNER_B,
        analytics_area_id: AREA_2,
        updated_at: AT_2,
        review_postponed_at: null,
      });

      installTransport({
        triage: () => json({ items: [olderRow], page: { has_more: false } }),
        detail: () => json(newerDetail),
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('최신 제목 본문');
      await within(panel).findByRole('button', { name: /담당자 B/ });
      await within(panel).findByTestId('triage-aa-picker');

      expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'on');

      if (action === 'confirm') {
        fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
      } else if (action === 'finding') {
        fireEvent.click(within(panel).getByRole('button', { name: /Finding 만들기/ }));
      } else {
        fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
      }

      await waitFor(() => expect(patchCalls).toHaveLength(1));
      expect(patchCalls[0]?.ifMatch).toBe(AT_2);
      if (action === 'postpone') {
        expect(patchCalls[0]?.body).toEqual({ postpone_review: true });
      } else {
        expect(patchCalls[0]?.body).toMatchObject({
          severity: 'high',
          owner_user_id: OWNER_B,
          owner_team_id: null,
          analytics_area_id: AREA_2,
          triage_state: 'triaged',
        });
      }
    },
  );

  it('2. when queue row is newer than a cached detail, row values and updated_at are the base', async () => {
    const olderCachedDetail = detailEnvelope(VOC_1, '캐시된 옛 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerRow = listRow(VOC_1, '최신 행 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    client.setQueryData(['voc', VOC_1], olderCachedDetail);
    installTransport({
      triage: () => json({ items: [newerRow], page: { has_more: false } }),
      detail: () => json(olderCachedDetail),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('캐시된 옛 제목 본문');
    await within(panel).findByRole('button', { name: /담당자 B/ });
    await within(panel).findByTestId('triage-aa-picker');

    expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'on');

    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_2);
    expect(patchCalls[0]?.body).toMatchObject({
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
    });
  });

  it('3. while a value is picked, a newer detail keeps the pick, updates untouched fields, and sends both with the new If-Match', async () => {
    const initialRow = listRow(VOC_1, '초기 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
    });
    let currentDetail = detailEnvelope(VOC_1, '초기 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [initialRow], page: { has_more: false } }),
      detail: () => json(currentDetail),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('초기 제목 본문');
    await within(panel).findByRole('button', { name: /담당자 B/ });
    await within(panel).findByTestId('triage-aa-picker');

    // User picks severity 'critical'.
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    // Newer detail arrives with updated owner and area.
    currentDetail = detailEnvelope(VOC_1, '변경된 제목', {
      severity: 'medium',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_3,
      updated_at: AT_2,
      review_postponed_at: null,
    });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await screen.findByText('변경된 제목 본문');

    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('radio', { name: '영역 C' })).toHaveAttribute('data-state', 'on');

    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_2);
    expect(patchCalls[0]?.body).toMatchObject({
      severity: 'critical',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_3,
    });
  });

  it('4. a real 409 conflict after the newest answer keeps today’s error and rollback handling', async () => {
    const olderRow = listRow(VOC_1, '초기 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => json(newerDetail),
      patch: () => json({ code: 'conflict.stale_write', message: 'stale' }, 409),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));

    await waitFor(() =>
      expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true),
    );
    expect(patchCalls[0]?.ifMatch).toBe(AT_2);
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('5a. a detail with an equal updated_at leaves the row as the base', async () => {
    const row = listRow(VOC_1, '행 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_2,
    });
    const equalTimeDetail = detailEnvelope(VOC_1, '동시각 상세 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [row], page: { has_more: false } }),
      detail: () => json(equalTimeDetail),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('동시각 상세 제목 본문');
    await within(panel).findByRole('button', { name: /담당자 A/ });
    await within(panel).findByTestId('triage-aa-picker');

    expect(within(panel).getByRole('button', { name: '낮음' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('radio', { name: '영역 A' })).toHaveAttribute('data-state', 'on');
  });

  it('5b. a summary detail is never the base', async () => {
    const row = listRow(VOC_1, '행 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
    });

    installTransport({
      triage: () => json({ items: [row], page: { has_more: false } }),
      detail: () => json(summaryEnvelope(VOC_1)),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await within(panel).findByText(/권한 요청이 필요/);
    expect(within(panel).queryByRole('button', { name: /확정/ })).toBeNull();
  });

  it('6. when review_postponed_at key is absent on a newer detail, every field, postpone button and If-Match come from the row', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: POSTPONED_AT,
    });
    const newerDetailWithoutKey = detailEnvelope(VOC_1, '키 없는 상세 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      omitReviewPostponedAt: true,
    });

    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => json(newerDetailWithoutKey),
    });

    mountTriage({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('키 없는 상세 제목 본문');
    await within(panel).findByRole('button', { name: /담당자 A/ });
    await within(panel).findByTestId('triage-aa-picker');

    // Every field comes from the row.
    expect(within(panel).getByRole('button', { name: '낮음' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('radio', { name: '영역 A' })).toHaveAttribute('data-state', 'on');
    // Postpone button follows the row (already postponed -> disabled).
    expect(within(panel).getByRole('button', { name: /보류/ })).toBeDisabled();

    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_1);
    expect(patchCalls[0]?.body).toMatchObject({
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
    });
  });

  it.each([
    {
      name: 'newer detail postponed while row is not',
      rowPostponed: null,
      detailPostponed: POSTPONED_AT,
      expectPostponeDisabled: true,
    },
    {
      name: 'newer detail not postponed while row is postponed',
      rowPostponed: POSTPONED_AT,
      detailPostponed: null,
      expectPostponeDisabled: false,
    },
  ])(
    '7. $name: postpone button and confirm undo follow the detail',
    async ({ rowPostponed, detailPostponed, expectPostponeDisabled }) => {
      const olderRow = listRow(VOC_1, '행 제목', {
        severity: 'low',
        owner_user_id: OWNER_A,
        analytics_area_id: AREA_1,
        updated_at: AT_1,
        review_postponed_at: rowPostponed,
      });
      const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
        severity: 'high',
        owner_user_id: OWNER_B,
        analytics_area_id: AREA_2,
        updated_at: AT_2,
        review_postponed_at: detailPostponed,
      });

      installTransport({
        triage: () => json({ items: [olderRow], page: { has_more: false } }),
        detail: () => json(newerDetail),
      });

      mountTriage({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('최신 제목 본문');

      const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
      if (expectPostponeDisabled) {
        expect(postponeBtn).toBeDisabled();
      } else {
        expect(postponeBtn).toBeEnabled();
      }

      fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
      await waitFor(() => expect(patchCalls).toHaveLength(1));

      const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
      expect(undoNotice).toBeDefined();
      await act(async () => {
        undoNotice?.action?.onAction();
      });

      await waitFor(() => expect(patchCalls).toHaveLength(2));
      if (detailPostponed !== null) {
        expect(patchCalls[1]?.body.restore_review_postponed_at).toBe(detailPostponed);
      } else {
        expect(patchCalls[1]?.body).not.toHaveProperty('restore_review_postponed_at');
      }
    },
  );

  it('8. undo of a confirm based on the detail restores the detail’s saved values', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'low',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => json(newerDetail),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_2);
    expect(patchCalls[0]?.body.severity).toBe('critical');

    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });

    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toMatchObject({
      triage_state: 'untriaged',
      severity: 'high',
      owner_user_id: OWNER_B,
      owner_team_id: null,
      analytics_area_id: AREA_2,
    });
  });

  it('9a. C1: on high tab with one VOC and newer detail, postpone keeps button disabled while list read is held (and if it fails) and enables again after undo', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    let triageReads = 0;
    let afterUndo = false;
    const heldAfterPostpone = deferred<Response>();
    const heldAfterUndo = deferred<Response>();
    let patchCount = 0;

    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [olderRow], page: { has_more: false } });
        if (afterUndo) return heldAfterUndo.promise;
        if (triageReads === 2) return heldAfterPostpone.promise;
        return json({ code: 'internal_error', message: 'fail' }, 500);
      },
      detail: () => json(newerDetail),
      patch: (id, parsed) => {
        patchCount += 1;
        return json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: patchCount === 1 ? AT_3 : AT_4,
            triage_state: parsed.postpone_review === false ? 'untriaged' : 'untriaged',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    expect(postponeBtn).toBeEnabled();

    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_2);
    expect(patchCalls[0]?.body).toEqual({ postpone_review: true });
    await waitFor(() => expect(triageReads).toBe(2));

    // While the list read is held after postpone, the mark disables the postpone button with its reason.
    expect(postponeBtn).toBeDisabled();
    expect(postponeBtn.parentElement).toHaveAttribute('title', '이미 보류된 VOC입니다.');
    fireEvent.click(postponeBtn);
    expect(patchCalls).toHaveLength(1);

    // Even if the list read fails (so the post-write refresh wait ends), the mark still keeps postpone disabled.
    await act(async () => {
      heldAfterPostpone.resolve(json({ code: 'internal_error', message: 'fail' }, 500));
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));
    expect(postponeBtn).toBeDisabled();
    expect(postponeBtn.parentElement).toHaveAttribute('title', '이미 보류된 VOC입니다.');
    fireEvent.click(postponeBtn);
    expect(patchCalls).toHaveLength(1);

    // After undo, the mark becomes null and the postpone button is enabled again once the refresh ends.
    afterUndo = true;
    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toEqual({ postpone_review: false });

    await act(async () => {
      heldAfterUndo.resolve(
        json({
          items: [
            listRow(VOC_1, '최신 제목', {
              severity: 'high',
              owner_user_id: OWNER_B,
              analytics_area_id: AREA_2,
              updated_at: AT_4,
              review_postponed_at: null,
            }),
          ],
          page: { has_more: false },
        }),
      );
    });
    await waitFor(() => expect(postponeBtn).toBeEnabled());
    expect(postponeBtn.parentElement).not.toHaveAttribute('title');
  });

  it('9b. C1: after a refused postpone on high tab, the postpone button is enabled again', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => json(newerDetail),
      patch: () => json({ code: 'conflict.stale_write', message: 'stale' }, 409),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    fireEvent.click(postponeBtn);
    await waitFor(() =>
      expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true),
    );
    await waitFor(() => expect(postponeBtn).toBeEnabled());
    expect(postponeBtn.parentElement).not.toHaveAttribute('title');
  });

  it('9c. C1: newer detail saying not postponed over an older postponed row leaves postpone enabled when there is no mark', async () => {
    const olderPostponedRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: POSTPONED_AT,
    });
    const newerUnpostponedDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });

    installTransport({
      triage: () => json({ items: [olderPostponedRow], page: { has_more: false } }),
      detail: () => json(newerUnpostponedDetail),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    expect(postponeBtn).toBeEnabled();
    expect(postponeBtn.parentElement).not.toHaveAttribute('title');
  });

  it('10a. C2: after postpone succeeds and while detail read is held, confirm waits while picks stay usable, then sends the new version', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    let detailReads = 0;
    const releaseDetailRead = deferred<undefined>();
    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(newerDetail);
        return releaseDetailRead.promise.then(() =>
          json(
            detailEnvelope(VOC_1, '최신 제목', {
              severity: 'high',
              owner_user_id: OWNER_B,
              analytics_area_id: AREA_2,
              updated_at: AT_3,
              review_postponed_at: AT_3,
            }),
          ),
        );
      },
      patch: (id, parsed) =>
        json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: parsed.postpone_review ? AT_3 : AT_4,
            triage_state: parsed.postpone_review ? 'untriaged' : 'triaged',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(detailReads).toBe(2));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    const findingBtn = within(panel).getByRole('button', { name: /Finding 만들기/ });
    expect(confirmBtn).toBeDisabled();
    expect(findingBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(patchCalls).toHaveLength(1);

    // Picks stay possible while waiting for the detail read.
    const criticalBtn = within(panel).getByRole('button', { name: '심각' });
    expect(criticalBtn).toBeEnabled();
    fireEvent.click(criticalBtn);
    expect(criticalBtn).toHaveAttribute('aria-pressed', 'true');

    // When the detail answers with the newer version, confirm becomes enabled and sends AT_3.
    await act(async () => {
      releaseDetailRead.resolve(undefined);
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toMatchObject({
      severity: 'critical',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      triage_state: 'triaged',
    });
  });

  it('10b. C2: after undo succeeds and while detail read is held, confirm waits, then sends the compensated version', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_2,
      review_postponed_at: null,
    });

    let detailReads = 0;
    const releaseDetailAfterUndo = deferred<undefined>();
    let patchCount = 0;
    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(newerDetail);
        if (detailReads === 2) {
          return json(
            detailEnvelope(VOC_1, '최신 제목', {
              severity: 'high',
              owner_user_id: OWNER_B,
              analytics_area_id: AREA_2,
              updated_at: AT_3,
              review_postponed_at: AT_3,
            }),
          );
        }
        return releaseDetailAfterUndo.promise.then(() =>
          json(
            detailEnvelope(VOC_1, '최신 제목', {
              severity: 'high',
              owner_user_id: OWNER_B,
              analytics_area_id: AREA_2,
              updated_at: AT_4,
              review_postponed_at: null,
            }),
          ),
        );
      },
      patch: (id, parsed) => {
        patchCount += 1;
        const version = patchCount === 1 ? AT_3 : patchCount === 2 ? AT_4 : '2026-11-20T00:20:00.000Z';
        return json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: version,
            triage_state: parsed.triage_state === 'triaged' ? 'triaged' : 'untriaged',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(detailReads).toBe(2));
    await waitFor(() => expect(client.isFetching({ queryKey: ['voc', VOC_1], exact: true })).toBe(0));

    // Undo is never held; compensating PATCH returns AT_4 and starts detailReads === 3.
    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    await waitFor(() => expect(detailReads).toBe(3));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(patchCalls).toHaveLength(2);

    await act(async () => {
      releaseDetailAfterUndo.resolve(undefined);
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_4);
  });

  it('10c. C2: when the detail read fails after a write, the panel is usable again', async () => {
    const olderRow = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const newerDetail = detailEnvelope(VOC_1, '최신 제목', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });

    let detailReads = 0;
    const heldDetailRead = deferred<Response>();
    installTransport({
      triage: () => json({ items: [olderRow], page: { has_more: false } }),
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(newerDetail);
        if (detailReads === 2) return heldDetailRead.promise;
        return json({ code: 'internal_error', message: 'boom' }, 500);
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(detailReads).toBe(2));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();

    await act(async () => {
      heldDetailRead.resolve(json({ code: 'internal_error', message: 'boom' }, 500));
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ['voc', VOC_1], exact: true })).toBe(0));
    await waitFor(() => expect(confirmBtn).toBeEnabled());
  });

  it('10d. C2: another VOC selected while the first VOC’s detail read is held is not held', async () => {
    const row1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const row2 = listRow(VOC_2, '두 번째 VOC', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detail1 = detailEnvelope(VOC_1, '첫 번째 최신', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });
    const detail2 = detailEnvelope(VOC_2, '두 번째 VOC', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });

    let detail1Reads = 0;
    const heldDetail1 = deferred<Response>();
    installTransport({
      triage: () => json({ items: [row1, row2], page: { has_more: false } }),
      detail: (id) => {
        if (id === VOC_1) {
          detail1Reads += 1;
          return detail1Reads === 1 ? json(detail1) : heldDetail1.promise;
        }
        return json(detail2);
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 최신 본문');

    // Postponing VOC_1 on high tab with 2 VOCs advances selection to VOC_2 while VOC_1's detail read is held.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await screen.findByText('두 번째 VOC 본문');

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.id).toBe(VOC_2);
    expect(patchCalls[1]?.ifMatch).toBe(AT_1);
  });

  it('11a. C1: after own postpone answers at v2, list settling at v3 not-postponed enables postpone and sends v3', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const rowV3Cleared = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_3,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });

    let triageReads = 0;
    const heldListAfterPostpone = deferred<Response>();
    let patchCount = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        if (triageReads === 2) return heldListAfterPostpone.promise;
        return json({ items: [rowV3Cleared], page: { has_more: false } });
      },
      detail: () => json(detailV1),
      patch: (id) => {
        patchCount += 1;
        return json(
          flatPatchEnvelope(id, '행 제목', {
            updated_at: patchCount === 1 ? AT_2 : AT_4,
            triage_state: 'untriaged',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(triageReads).toBe(2));

    await act(async () => {
      heldListAfterPostpone.resolve(json({ items: [rowV3Cleared], page: { has_more: false } }));
    });
    await waitFor(() => expect(postponeBtn).toBeEnabled());

    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toEqual({ postpone_review: true });
  });

  it('11b. C1: after own postpone answers at v2, detail at v3 not-postponed enables postpone and sends v3 even while list is held', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV3Cleared = detailEnvelope(VOC_1, '최신 해제 제목', {
      severity: 'high',
      updated_at: AT_3,
      review_postponed_at: null,
    });

    let triageReads = 0;
    let detailReads = 0;
    const heldListAfterPostpone = deferred<Response>();
    let patchCount = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return heldListAfterPostpone.promise;
      },
      detail: () => {
        detailReads += 1;
        return json(detailReads === 1 ? detailV1 : detailV3Cleared);
      },
      patch: (id) => {
        patchCount += 1;
        return json(
          flatPatchEnvelope(id, '행 제목', {
            updated_at: patchCount === 1 ? AT_2 : AT_4,
            triage_state: 'untriaged',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await screen.findByText('최신 해제 제목 본문');
    await waitFor(() => expect(postponeBtn).toBeEnabled());

    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toEqual({ postpone_review: true });
  });

  it('12. C1 ownership: answer of a first undone postpone does not give its version to a second unanswered postpone mark', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const rowV2NotPostponed = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV2NotPostponed = detailEnvelope(VOC_1, '행 제목 v2', {
      severity: 'high',
      updated_at: AT_2,
      review_postponed_at: null,
    });

    const patch1 = deferred<Response>();
    const patch2 = deferred<Response>();
    let triageReads = 0;
    let detailAtV2 = false;
    let patchCount = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return json({ items: [detailAtV2 ? rowV2NotPostponed : rowV1], page: { has_more: false } });
      },
      detail: () => json(detailAtV2 ? detailV2NotPostponed : detailV1),
      patch: (_id, body) => {
        patchCount += 1;
        if (patchCount === 1) return patch1.promise;
        if (body.postpone_review === true) return patch2.promise;
        return json({ code: 'conflict.stale_write', message: 'stale' }, 409);
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    // First postpone (held).
    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Undo first postpone while in flight -> local null mark enables postpone again.
    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(postponeBtn).toBeEnabled());

    // Second postpone (held, unanswered).
    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(postponeBtn).toBeDisabled();

    // First postpone answers at AT_2, and both list and detail settle at AT_2 with review_postponed_at: null.
    detailAtV2 = true;
    await act(async () => {
      patch1.resolve(
        json(flatPatchEnvelope(VOC_1, '행 제목', { updated_at: AT_2, triage_state: 'untriaged' })),
      );
    });
    await screen.findByText('행 제목 v2 본문');
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));

    // Second mark has no version yet, so AT_2 must not end it.
    expect(postponeBtn).toBeDisabled();
    expect(postponeBtn.parentElement).toHaveAttribute('title', '이미 보류된 VOC입니다.');
  });

  it('13. C2: reverse-delivered answers keep the highest version so confirm waits for v3 and sends If-Match v3', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const rowV2 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_2,
      review_postponed_at: AT_2,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV3 = detailEnvelope(VOC_1, '최신 v3 제목', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_3,
      review_postponed_at: AT_3,
    });

    const patch1Reply = deferred<Response>();
    const releaseDetailV3 = deferred<undefined>();
    const heldListAfterPatch2 = deferred<Response>();
    let triageReads = 0;
    let detailReads = 0;
    let patchCount = 0;

    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        if (triageReads === 2) return json({ items: [rowV2], page: { has_more: false } });
        return heldListAfterPatch2.promise;
      },
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(detailV1);
        return releaseDetailV3.promise.then(() => json(detailV3));
      },
      patch: (id, body) => {
        patchCount += 1;
        if (patchCount === 1) return patch1Reply.promise;
        if (patchCount === 2) {
          return json(
            flatPatchEnvelope(id, '행 제목', { updated_at: AT_3, triage_state: 'untriaged' }),
          );
        }
        if (body.postpone_review === false) {
          return json({ code: 'conflict.stale_write', message: 'stale' }, 409);
        }
        return json(
          flatPatchEnvelope(id, '최신 v3 제목', { updated_at: AT_4, triage_state: 'triaged' }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    // 1. First postpone commits AT_2 on server, HTTP reply held.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // 2. Undo while in flight -> list refresh returns AT_2; local null mark enables second postpone.
    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(triageReads).toBe(2));
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));

    // 3. Second postpone sends AT_2 and answers AT_3; detail refetch for AT_3 is held.
    const postponeBtn = within(panel).getByRole('button', { name: /보류/ });
    expect(postponeBtn).toBeEnabled();
    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();

    // 4. First postpone's AT_2 reply arrives late (reverse order) -> must NOT lower known version AT_3.
    await act(async () => {
      patch1Reply.resolve(
        json(flatPatchEnvelope(VOC_1, '행 제목', { updated_at: AT_2, triage_state: 'untriaged' })),
      );
    });
    // Wait for patch 1's compensation (which gets 409) to settle.
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_2);
    expect(patchCalls[2]?.body).toEqual({ postpone_review: false });

    // Confirm must STILL wait for AT_3 while detail is held and base is AT_2.
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(patchCalls).toHaveLength(3);

    // 5. Detail resolves with AT_3 -> confirm becomes enabled and sends If-Match: AT_3.
    await act(async () => {
      releaseDetailV3.resolve(undefined);
    });
    await screen.findByText('최신 v3 제목 본문');
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(4));
    expect(patchCalls[3]?.ifMatch).toBe(AT_3);
  });

  it('14. C2 remount: after postpone answers, switching to an empty tab and back before reads end keeps confirm waiting', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV3 = detailEnvelope(VOC_1, '최신 v3 제목', {
      severity: 'high',
      updated_at: AT_3,
      review_postponed_at: AT_3,
    });

    let highReads = 0;
    let detailReads = 0;
    const heldList = deferred<Response>();
    const heldDetails: Array<ReturnType<typeof deferred<Response>>> = [];
    installTransport({
      triage: (url) => {
        const tab = url.searchParams.get('tab');
        if (tab === 'unassigned') return json({ items: [], page: { has_more: false } });
        highReads += 1;
        if (highReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(detailV1);
        const d = deferred<Response>();
        heldDetails.push(d);
        return d.promise;
      },
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '행 제목', {
            updated_at: body.postpone_review ? AT_3 : AT_4,
            triage_state: body.postpone_review ? 'untriaged' : 'triaged',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Switch to empty unassigned tab -> unmounts TriagePanel.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    // Switch back to high tab before reads end -> remounts TriagePanel with cached AT_1 row.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    const remountedPanel = await screen.findByTestId('triage-panel-column');
    const confirmBtn = within(remountedPanel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(patchCalls).toHaveLength(1);

    // Resolving the active detail read with AT_3 enables confirm and sends AT_3.
    await act(async () => {
      for (const d of heldDetails) d.resolve(json(detailV3));
    });
    await screen.findByText('최신 v3 제목 본문');
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('15a. C5: a held cursor page does not block actions once the VOC detail read finishes', async () => {
    const rowV1 = listRow(VOC_1, '첫 페이지 VOC', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '첫 페이지 VOC', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });

    let firstPageReads = 0;
    let detailReads = 0;
    const heldCursorPage = deferred<Response>();
    installTransport({
      triage: (url) => {
        if (url.searchParams.get('cursor')) return heldCursorPage.promise;
        firstPageReads += 1;
        if (firstPageReads === 1) {
          return json({
            items: [rowV1],
            page: { has_more: true, cursor: 'cursor-2' },
          });
        }
        return json({ code: 'internal_error', message: 'fail' }, 500);
      },
      detail: () => {
        detailReads += 1;
        return json(detailV1);
      },
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '첫 페이지 VOC', {
            updated_at: body.postpone_review ? AT_3 : AT_4,
            triage_state: body.postpone_review ? 'untriaged' : 'triaged',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 페이지 VOC 본문');

    // Start Load More and hold the cursor page indefinitely.
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBeGreaterThan(0));

    // Postpone -> PATCH answers AT_3; detail read runs and finishes (still AT_1), while cursor page is still held.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(client.isFetching({ queryKey: ['voc', VOC_1], exact: true })).toBe(0));

    // Cursor page is still fetching, yet Confirm and Finding are usable.
    expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBeGreaterThan(0);
    expect(within(panel).getByRole('button', { name: /확정/ })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: /Finding 만들기/ })).toBeEnabled();
  });

  it('15b. C5: when the VOC detail read fails after its retries, actions become usable', async () => {
    const rowV1 = listRow(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detailV1 = detailEnvelope(VOC_1, '행 제목', {
      severity: 'high',
      updated_at: AT_1,
      review_postponed_at: null,
    });

    let triageReads = 0;
    let detailReads = 0;
    const heldList = deferred<Response>();
    const heldDetail = deferred<Response>();
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(detailV1);
        if (detailReads === 2) return heldDetail.promise;
        return json({ code: 'internal_error', message: 'boom' }, 500);
      },
      patch: (id) =>
        json(flatPatchEnvelope(id, '행 제목', { updated_at: AT_3, triage_state: 'untriaged' })),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() => expect(detailReads).toBe(2));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();

    await act(async () => {
      heldDetail.resolve(json({ code: 'internal_error', message: 'boom' }, 500));
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ['voc', VOC_1], exact: true })).toBe(0));
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    expect(within(panel).getByRole('button', { name: /Finding 만들기/ })).toBeEnabled();
  });

  it('16. C6: retained-row undo after confirm sends no restore_review_postponed_at when server value was null', async () => {
    const row1 = listRow(VOC_1, '원래 VOC', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const row2 = listRow(VOC_2, '밀어낸 VOC', {
      severity: 'critical',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
      updated_at: AT_1,
      review_postponed_at: null,
    });
    const detail1 = detailEnvelope(VOC_1, '원래 VOC', {
      severity: 'high',
      owner_user_id: OWNER_A,
      analytics_area_id: AREA_1,
      updated_at: AT_1,
      review_postponed_at: null,
    });

    const heldPostpone = deferred<Response>();
    const heldDetailOnReturn = deferred<Response>();
    let returnFromEmpty = false;
    let replaceHighList = false;
    installTransport({
      triage: (url) => {
        if (url.searchParams.get('tab') === 'unassigned') {
          return json({ items: [], page: { has_more: false } });
        }
        return json({
          items: replaceHighList ? [row2] : [row1],
          page: { has_more: false },
        });
      },
      detail: (id) => {
        if (id === VOC_1 && returnFromEmpty) return heldDetailOnReturn.promise;
        return json(detail1);
      },
      patch: (id, body) => {
        if (body.postpone_review === true) return heldPostpone.promise;
        return json(
          flatPatchEnvelope(id, '원래 VOC', {
            updated_at: body.triage_state === 'triaged' ? AT_2 : AT_3,
            triage_state: body.triage_state === 'triaged' ? 'triaged' : 'untriaged',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('원래 VOC 본문');

    // Hold forward postpone so server stays unpostponed while route keeps the local postpone mark.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Visit empty unassigned tab, then return to high while VOC_1 detail read stays running.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    returnFromEmpty = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc', VOC_1], exact: true, refetchType: 'none' });
    });
    fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    const remountedPanel = await screen.findByTestId('triage-panel-column');
    await waitFor(() => expect(client.isFetching({ queryKey: ['voc', VOC_1], exact: true })).toBe(1));

    // Refresh high list without VOC_1 -> VocTriageScreen retains shown (waitingForDetail === true).
    replaceHighList = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'] });
    });
    await screen.findByText('밀어낸 VOC');
    expect(within(remountedPanel).getByText('원래 VOC')).toBeInTheDocument();
    expect(within(remountedPanel).getByRole('button', { name: /보류/ })).toBeDisabled();

    // Confirm on the retained row, then Undo -> undo body must have no restore_review_postponed_at.
    fireEvent.click(within(remountedPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.body.triage_state).toBe('triaged');

    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.body.triage_state).toBe('untriaged');
    expect(patchCalls[2]?.body).not.toHaveProperty('restore_review_postponed_at');
  });
});
