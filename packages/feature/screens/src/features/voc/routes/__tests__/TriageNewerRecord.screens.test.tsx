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
const VOC_3 = '10000000-0000-4000-8000-000000000103';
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
  navCounts?: Responder;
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
      if (url.pathname === '/nav/counts') {
        if (handlers.navCounts) return handlers.navCounts(url, init);
        return json({ counts: { 'voc.triage': 2 } });
      }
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

  it('10a. after postpone answers, confirm is enabled at once while picks stay usable and sends the answered version', async () => {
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

    const heldList = deferred<Response>();
    let triageReads = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [olderRow], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => json(newerDetail),
      patch: (id, parsed) =>
        json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: parsed.postpone_review ? AT_3 : AT_4,
            triage_state: parsed.postpone_review ? 'untriaged' : 'triaged',
            severity: (parsed.severity as VocListItem['severity']) ?? 'high',
            owner_user_id:
              parsed.owner_user_id !== undefined ? (parsed.owner_user_id as string | null) : OWNER_B,
            analytics_area_id:
              parsed.analytics_area_id !== undefined
                ? (parsed.analytics_area_id as string | null)
                : AREA_2,
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    const findingBtn = within(panel).getByRole('button', { name: /Finding 만들기/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    expect(findingBtn).toBeEnabled();

    // Picks stay usable and are sent with the answered version AT_3.
    const criticalBtn = within(panel).getByRole('button', { name: '심각' });
    expect(criticalBtn).toBeEnabled();
    fireEvent.click(criticalBtn);
    expect(criticalBtn).toHaveAttribute('aria-pressed', 'true');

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

  it('10b. after undo succeeds, confirm is enabled at once and sends the compensated version', async () => {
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

    const heldList = deferred<Response>();
    let triageReads = 0;
    let patchCount = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [olderRow], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => json(newerDetail),
      patch: (id, parsed) => {
        patchCount += 1;
        const version = patchCount === 1 ? AT_3 : patchCount === 2 ? AT_4 : '2026-11-20T00:20:00.000Z';
        return json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: version,
            triage_state: parsed.triage_state === 'triaged' ? 'triaged' : 'untriaged',
            severity: 'high',
            owner_user_id: OWNER_B,
            analytics_area_id: AREA_2,
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Undo is never held; compensating PATCH returns AT_4 and confirm is ready at once.
    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(2));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_4);
  });

  it('10c. a failed or held read after a write does not block confirm or lose the answered version', async () => {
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

    let triageReads = 0;
    let detailReads = 0;
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [olderRow], page: { has_more: false } });
        return json({ code: 'internal_error', message: 'boom' }, 500);
      },
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(newerDetail);
        return json({ code: 'internal_error', message: 'boom' }, 500);
      },
      patch: (id, parsed) =>
        json(
          flatPatchEnvelope(id, '최신 제목', {
            updated_at: parsed.postpone_review ? AT_3 : AT_4,
            triage_state: parsed.postpone_review ? 'untriaged' : 'triaged',
            severity: 'high',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('최신 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('10d. after the first VOC’s postpone answers while its detail read is held, the next VOC can be confirmed', async () => {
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
          return heldDetail1.promise;
        }
        return json(detail2);
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await waitFor(() => expect(detail1Reads).toBe(1));

    // Postponing VOC_1 on high tab with 2 VOCs advances selection to VOC_2 while VOC_1's detail read is genuinely held.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_1);
    await screen.findByText('두 번째 VOC 본문');
    expect(detail1Reads).toBe(1);
    expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();

    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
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
    await waitFor(() => expect(postponeBtn).toBeDisabled());

    // A later detail re-read (such as on window focus) brings v3 not-postponed while the list is still held.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await screen.findByText('최신 해제 제목 본문');
    await waitFor(() => expect(postponeBtn).toBeEnabled());

    fireEvent.click(postponeBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
    expect(patchCalls[1]?.body).toEqual({ postpone_review: true });
  });

  it('14. after postpone answers, switching to an empty tab and back while reads wait keeps confirm ready with the answered version', async () => {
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

    let highReads = 0;
    let detailReads = 0;
    const heldList = deferred<Response>();
    installTransport({
      triage: (url) => {
        const tab = url.searchParams.get('tab');
        if (tab === 'unassigned') return json({ items: [], page: { has_more: false } });
        highReads += 1;
        if (highReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => ++detailReads === 1 ? json(detailV1) : new Promise<Response>(() => {}),
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '행 제목', {
            updated_at: body.postpone_review ? AT_3 : AT_4,
            triage_state: body.postpone_review ? 'untriaged' : 'triaged',
            severity: 'high',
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

    // Switch back to high tab while reads wait -> remounts TriagePanel with cached AT_1 row,
    // yet confirm is enabled at once and sends AT_3 from the command version.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    const remountedPanel = await screen.findByTestId('triage-panel-column');
    const confirmBtn = within(remountedPanel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeEnabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('15a. a held cursor page does not block actions once postpone answers', async () => {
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
      detail: () => json(detailV1),
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '첫 페이지 VOC', {
            updated_at: body.postpone_review ? AT_3 : AT_4,
            triage_state: body.postpone_review ? 'untriaged' : 'triaged',
            severity: 'high',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 페이지 VOC 본문');

    // Start Load More and hold the cursor page indefinitely.
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBeGreaterThan(0));

    // Postpone answers AT_3 while cursor page is still held -> Confirm and Finding stay usable.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBeGreaterThan(0);
    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    expect(within(panel).getByRole('button', { name: /Finding 만들기/ })).toBeEnabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('15b. a failed detail read after postpone does not block actions or lose the answered version', async () => {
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
    installTransport({
      triage: () => {
        triageReads += 1;
        if (triageReads === 1) return json({ items: [rowV1], page: { has_more: false } });
        return heldList.promise;
      },
      detail: () => {
        detailReads += 1;
        if (detailReads === 1) return json(detailV1);
        return json({ code: 'internal_error', message: 'boom' }, 500);
      },
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '행 제목', {
            updated_at: body.postpone_review ? AT_3 : AT_4,
            triage_state: body.postpone_review ? 'untriaged' : 'triaged',
            severity: 'high',
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('행 제목 본문');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Even if a detail re-read fails with 500, Confirm and Finding stay usable and send AT_3.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true }).catch(() => undefined);
    });
    const confirmBtn = within(panel).getByRole('button', { name: /확정/ });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    expect(within(panel).getByRole('button', { name: /Finding 만들기/ })).toBeEnabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('16. retained-row undo after confirm restores the answered postponement timestamp, never a client clock mark', async () => {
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

    const heldDetailOnReturn = deferred<Response>();
    let returnFromEmpty = false;
    let stored = row1;
    let replaceHighList = false;
    installTransport({
      triage: (url) => {
        if (url.searchParams.get('tab') === 'unassigned') {
          return json({ items: [], page: { has_more: false } });
        }
        return json({
          items: replaceHighList ? [row2] : [stored],
          page: { has_more: false },
        });
      },
      detail: (id) => {
        if (id === VOC_1 && returnFromEmpty) return heldDetailOnReturn.promise;
        return json(detail1);
      },
      patch: (id, body) => {
        if (body.postpone_review === true) {
          stored = { ...stored, updated_at: AT_2, review_postponed_at: AT_2 };
          return json(
            flatPatchEnvelope(id, '원래 VOC', {
              updated_at: AT_2,
              triage_state: 'untriaged',
              severity: 'high',
              owner_user_id: OWNER_A,
              analytics_area_id: AREA_1,
            }),
          );
        }
        return json(
          flatPatchEnvelope(id, '원래 VOC', {
            updated_at: body.triage_state === 'triaged' ? AT_3 : AT_4,
            triage_state: body.triage_state === 'triaged' ? 'triaged' : 'untriaged',
            severity: 'high',
            owner_user_id: OWNER_A,
            analytics_area_id: AREA_1,
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('원래 VOC 본문');

    // Postpone answers AT_2 and the list reads review_postponed_at: AT_2.
    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await waitFor(() => expect(within(panel).getByRole('button', { name: /보류/ })).toBeDisabled());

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

    // Confirm on the retained row (sends AT_2), then Undo -> restores exact server timestamp AT_2.
    fireEvent.click(within(remountedPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
    expect(patchCalls[1]?.body.triage_state).toBe('triaged');

    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.body.triage_state).toBe('untriaged');
    expect(patchCalls[2]?.body.restore_review_postponed_at).toBe(AT_2);
  });

  it('16b. retained-row undo after confirm omits restore_review_postponed_at when saved postponement is null', async () => {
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
      patch: (id, body) =>
        json(
          flatPatchEnvelope(id, '원래 VOC', {
            updated_at: body.triage_state === 'triaged' ? AT_2 : AT_3,
            triage_state: body.triage_state === 'triaged' ? 'triaged' : 'untriaged',
            severity: 'high',
            owner_user_id: OWNER_A,
            analytics_area_id: AREA_1,
          }),
        ),
    });

    mountTriage({ view: 'triage', tab: 'high', managedSystem: MS_A });
    await screen.findByTestId('triage-panel-column');
    await screen.findByText('원래 VOC 본문');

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
    expect(within(remountedPanel).getByRole('button', { name: /보류/ })).toBeEnabled();

    // Confirm on the retained row (sends AT_1), then Undo -> restore_review_postponed_at is omitted.
    fireEvent.click(within(remountedPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]?.ifMatch).toBe(AT_1);

    const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
    expect(undoNotice).toBeDefined();
    await act(async () => {
      undoNotice?.action?.onAction();
    });
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.body.triage_state).toBe('untriaged');
    expect(patchCalls[1]?.body.restore_review_postponed_at).toBeUndefined();
  });
});

describe('triage screen follows its own saved record and holds a running command (#4888)', () => {
  let setSearchParams: (s: Record<string, string>) => void;

  function mountNav(initial: Record<string, string>) {
    function Harness() {
      const [search, set] = React.useState<Record<string, string>>(initial);
      setSearchParams = set;
      const host: HostSeam = {
        canLink: () => true,
        Link: ({ to, children, ...rest }) => (
          <a href={to} {...rest}>
            {children}
          </a>
        ),
        useSearch: () => search,
        useNavigate: () => (to) =>
          set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
        useHere: () => `/vocs?${new URLSearchParams(search).toString()}`,
        useTitle: () => undefined,
        notify: (n) => {
          notices.push(n);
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

  const HIGH = { view: 'triage', tab: 'high', managedSystem: MS_A, selected: VOC_1 };
  const T0 = '원래 VOC';
  const v = (at: string, o: Partial<VocListItem> = {}) =>
    listRow(VOC_1, T0, { severity: 'high', updated_at: at, ...o });
  const list = (...items: VocListItem[]) => json({ items, page: { has_more: false } });
  const ans = (at: string, triage_state: VocListItem['triage_state']) =>
    json(flatPatchEnvelope(VOC_1, T0, { updated_at: at, triage_state, severity: 'high' }));
  const btn = (re: RegExp) =>
    within(screen.getByTestId('triage-panel-column')).getByRole('button', { name: re });
  const undo = () =>
    act(async () => {
      [...notices].reverse().find((n) => n.action?.label === '실행 취소')?.action?.onAction();
    });
  const never = () => new Promise<Response>(() => undefined);
  const quiet = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
  const row = () => screen.getByRole('button', { name: /VOC-101/ });
  const fast = { timeout: 1500 };

  it('restores the row after undo when the panel remounts in the same session before the answer', async () => {
    const forward = deferred<Response>();
    const compensation = deferred<Response>();
    installTransport({
      triage: (url) => url.searchParams.get('tab') === 'unassigned'
        ? list()
        : list(v(AT_1), listRow(VOC_2, '다음 VOC', { severity: 'high' })),
      detail: (id) => json(detailEnvelope(id, id === VOC_1 ? T0 : '다음 VOC')),
      patch: () => (patchCalls.length === 1 ? forward.promise : compensation.promise),
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);

    fireEvent.click(btn(/확정/));
    await screen.findByText('다음 VOC 본문');
    expect(screen.queryByRole('button', { name: /VOC-101/ })).toBeNull();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());
    act(() => setSearchParams({ ...HIGH, selected: VOC_2 }));
    await screen.findByText('다음 VOC 본문');

    await act(async () => forward.resolve(ans(AT_2, 'triaged')));
    await undo();
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]).toMatchObject({ id: VOC_1, ifMatch: AT_2 });

    await act(async () => compensation.resolve(ans(AT_3, 'untriaged')));
    expect(await screen.findByRole('button', { name: /VOC-101/ })).toBeInTheDocument();
  });

  it('P1. after postpone is answered, confirm is ready at once and sends the newest saved version even if reads fail or wait', async () => {
    let lists = 0;
    let details = 0;
    installTransport({
      triage: () => (++lists === 1 ? list(v(AT_1)) : never()),
      detail: () =>
        ++details === 1
          ? json(detailEnvelope(VOC_1, T0, v(AT_1)))
          : json({ code: 'internal', message: 'x' }, 500),
      patch: (_id, b) => (b.postpone_review ? ans(AT_2, 'untriaged') : ans(AT_3, 'triaged')),
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    expect(btn(/보류/)).toBeDisabled();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
  });

  it('P2. while postpone undo is in flight, no new command leaves for that VOC, and after undo completes the next confirm sends the restored version', async () => {
    const first = deferred<Response>();
    const comp = deferred<Response>();
    let lists = 0;
    let committed = false;
    let restored = false;
    installTransport({
      triage: () =>
        ++lists === 1
          ? list(v(AT_1))
          : restored
            ? list(v(AT_3))
            : committed
            ? list(v(AT_2, { review_postponed_at: AT_2 }))
            : list(v(AT_1)),
      detail: () => json(detailEnvelope(VOC_1, T0, v(AT_1))),
      patch: (_id, b) =>
        b.postpone_review === true
          ? first.promise
          : b.postpone_review === false
            ? comp.promise
            : ans(AT_4, 'triaged'),
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await undo();
    expect(within(row()).queryByText('보류')).toBeNull();
    fireEvent.click(btn(/확정/));
    await quiet();
    expect(patchCalls).toHaveLength(1);
    committed = true;
    await act(async () => first.resolve(ans(AT_2, 'untriaged')));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    await quiet();
    expect(within(row()).queryByText('보류')).toBeNull();
    fireEvent.click(btn(/확정/));
    await quiet();
    expect(patchCalls).toHaveLength(2);
    restored = true;
    await act(async () => comp.resolve(ans(AT_3, 'untriaged')));
    await waitFor(() => expect(btn(/확정/)).toBeEnabled(), fast);
    expect(btn(/보류/)).toBeEnabled();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_3);
  });

  it('P3. when postpone undo is refused, the VOC stays postponed and the next confirm sends the postponed version', async () => {
    let lists = 0;
    const first = deferred<Response>();
    installTransport({
      triage: () => (++lists === 1 ? list(v(AT_1)) : never()),
      detail: () => json(detailEnvelope(VOC_1, T0, v(AT_1))),
      patch: (_id, b) =>
        b.postpone_review === true
          ? first.promise
          : b.postpone_review === false
            ? json({ code: 'permission.denied', message: 'x' }, 403)
            : ans(AT_4, 'triaged'),
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await undo();
    await act(async () => first.resolve(ans(AT_2, 'untriaged')));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    await quiet();
    expect(within(row()).getByText('보류')).toBeInTheDocument();
    expect(btn(/보류/)).toBeDisabled();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(3), fast);
    expect(patchCalls[2]?.ifMatch).toBe(AT_2);
  });

  it('P4. undoing a confirm that followed an own postpone restores the answered postponement timestamp', async () => {
    let lists = 0;
    let restored = false;
    installTransport({
      triage: () => restored ? list(v(AT_4, { review_postponed_at: AT_2 })) : (++lists === 1 ? list(v(AT_1)) : never()),
      detail: () => json(detailEnvelope(VOC_1, T0, v(AT_1))),
      patch: (_id, b) => {
        if (b.postpone_review) return ans(AT_2, 'untriaged');
        if (b.triage_state === 'triaged') return ans(AT_3, 'triaged');
        restored = true;
        return ans(AT_4, 'untriaged');
      },
    });
    mountNav({ view: 'triage', tab: 'high', managedSystem: MS_A });
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    await quiet();
    await undo();
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.body.restore_review_postponed_at).toBe(AT_2);
    await quiet();
    expect(within(row()).getByText('보류')).toBeInTheDocument();
  });

  it('P5. a successful post-save read supplies the next version even if it is older than the write answer', async () => {
    let server = v(AT_1);
    let n = 0;
    installTransport({
      triage: () => list(server),
      detail: () => json(detailEnvelope(VOC_1, T0, server)),
      patch: (_id, _b, ifMatch) => {
        n += 1;
        if (n === 1) {
          server = v(AT_2, { review_postponed_at: AT_3 });
          return ans(AT_3, 'untriaged');
        }
        return ifMatch === server.updated_at
          ? ans(AT_4, 'triaged')
          : json(
              {
                code: 'conflict.stale_write',
                message: 'stale',
                detail: { current_updated_at: server.updated_at },
              },
              409,
            );
      },
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
  });

  it('P6. switching to another Managed System and back while reads wait keeps the own saved version for confirm', async () => {
    let lists = 0;
    let details = 0;
    const OTHER = '10000000-0000-4000-8000-000000000002';
    installTransport({
      triage: (u) =>
        u.searchParams.get('managed_system_id') === OTHER
          ? list()
          : ++lists === 1
            ? list(v(AT_1))
            : never(),
      detail: () => ++details === 1 ? json(detailEnvelope(VOC_1, T0, v(AT_1))) : never(),
      patch: (_id, b) => (b.postpone_review ? ans(AT_2, 'untriaged') : ans(AT_3, 'triaged')),
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    act(() => setSearchParams({ view: 'triage', tab: 'high', managedSystem: OTHER }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());
    act(() => setSearchParams(HIGH));
    await screen.findByTestId('triage-panel-column');
    expect(btn(/보류/)).toBeDisabled();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
  });

  it('P7. an unanswered postpone keeps the VOC held across an older list read and a remounted panel until its answer arrives', async () => {
    const OTHER = '10000000-0000-4000-8000-000000000002';
    const first = deferred<Response>();
    let serverRow = v(AT_1);
    installTransport({
      triage: (u) => (u.searchParams.get('managed_system_id') === OTHER ? list() : list(serverRow)),
      detail: () => json(detailEnvelope(VOC_1, T0, serverRow)),
      patch: () => first.promise,
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    act(() => setSearchParams({ view: 'triage', tab: 'high', managedSystem: OTHER }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());
    act(() => setSearchParams(HIGH));
    await screen.findByTestId('triage-panel-column');
    await quiet();
    fireEvent.click(btn(/보류/));
    fireEvent.click(btn(/확정/));
    await quiet();
    expect(patchCalls).toHaveLength(1);
    serverRow = v(AT_2, { review_postponed_at: AT_2 });
    await act(async () => first.resolve(ans(AT_2, 'untriaged')));
    await waitFor(() => expect(btn(/확정/)).toBeEnabled(), fast);
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
  });

  it('P8. a newer saved change from another operator wins as soon as any read brings it', async () => {
    let server = v(AT_1);
    installTransport({
      triage: () => list(server),
      detail: () => json(detailEnvelope(VOC_1, T0, server)),
      patch: (_id, b) => {
        if (b.postpone_review) {
          server = v(AT_3, { severity: 'critical' });
          return ans(AT_2, 'untriaged');
        }
        return ans(AT_4, 'triaged');
      },
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');
    expect(btn(/보류/)).toBeEnabled();
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    expect(patchCalls[1]?.ifMatch).toBe(AT_3);
  });

  it('P9. when detail access is refused while postpone is in flight, the late answer is not shown if the VOC returns', async () => {
    const first = deferred<Response>();
    let refused = false;
    let reopened = false;
    installTransport({
      triage: () => (refused && !reopened ? list() : list(v(AT_1))),
      detail: () =>
        refused && !reopened
          ? json({ code: 'permission.denied', message: 'x' }, 403)
          : json(detailEnvelope(VOC_1, T0, v(AT_1))),
      patch: () => first.promise,
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    refused = true;
    await act(async () => {
      await client
        .refetchQueries({ queryKey: ['voc', VOC_1], exact: true })
        .catch(() => undefined);
    });
    await act(async () => first.resolve(ans(AT_2, 'untriaged')));
    await quiet();
    reopened = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'] });
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await screen.findByTestId('triage-panel-column');
    await waitFor(() => expect(btn(/보류/)).toBeEnabled(), fast);
    expect(within(row()).queryByText('보류')).toBeNull();
  });

  it('P10. switching to an unavailable Managed System and back keeps cached rows aligned with the own saved record', async () => {
    const OTHER = '10000000-0000-4000-8000-000000000002';
    let lists = 0;
    let details = 0;
    installTransport({
      triage: () => (++lists === 1 ? list(v(AT_1)) : never()),
      detail: () => ++details === 1 ? json(detailEnvelope(VOC_1, T0, v(AT_1))) : never(),
      patch: (_id, b) => (b.postpone_review ? ans(AT_2, 'untriaged') : ans(AT_3, 'triaged')),
    });
    const base = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes('/me/permissions/check') &&
        (String(input) + String(init?.body ?? '')).includes(OTHER)
          ? Promise.resolve(json({ state: 'blocked_non_requestable', decision: { allow: false } }))
          : base(input, init),
      ),
    );
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    act(() => setSearchParams({ view: 'triage', tab: 'high', managedSystem: OTHER }));
    await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
    await quiet();
    act(() => setSearchParams(HIGH));
    await screen.findByTestId('triage-panel-column');
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
  });

  it('C9a. after panel remount, undo of answered A answering before unanswered B keeps row hidden until B ends and keeps A’s saved version', async () => {
    const confirmB = deferred<Response>();
    let persisted = v(AT_1);
    installTransport({
      triage: (url) => (url.searchParams.get('tab') === 'unassigned' ? list() : list(persisted)),
      detail: () => json(detailEnvelope(VOC_1, T0, persisted)),
      patch: (_id, b) => {
        if (b.postpone_review === true) {
          persisted = v(AT_2, { review_postponed_at: AT_2 });
          return ans(AT_2, 'untriaged');
        }
        if (b.postpone_review === false) {
          persisted = v(AT_3);
          return ans(AT_3, 'untriaged');
        }
        if (b.triage_state === 'triaged' && patchCalls.length === 2) return confirmB.promise;
        return ans(AT_4, 'triaged');
      },
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);

    // Postpone A answers v2; capture its Undo notice.
    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    const undoNoticeA = notices.find((n) => n.action?.label === '실행 취소');
    expect(undoNoticeA).toBeDefined();

    // Remount the panel via the empty unassigned tab.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());
    fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    await screen.findByTestId('triage-panel-column');

    // Start Confirm B (unanswered, takes VOC_1 off the queue).
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]?.ifMatch).toBe(AT_2);
    expect(screen.queryByRole('button', { name: /VOC-101/ })).toBeNull();

    // Activate surviving Undo A while B is still unanswered -> A sends v2 and saves v3.
    await act(async () => undoNoticeA?.action?.onAction());
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_2);
    expect(patchCalls[2]?.body.postpone_review).toBe(false);
    await quiet();

    // Unanswered B still excludes the row from the queue.
    expect(screen.queryByRole('button', { name: /VOC-101/ })).toBeNull();

    // Now B fails with 409 naming v3 -> row returns, hold ends, next Confirm sends v3.
    await act(async () =>
      confirmB.resolve(
        json({ code: 'conflict.stale_write', message: 'conflict', detail: { current_updated_at: AT_3 } }, 409),
      ),
    );
    await screen.findByTestId('triage-panel-column');
    expect(row()).toBeInTheDocument();
    await waitFor(() => expect(btn(/확정/)).toBeEnabled(), fast);
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(4), fast);
    expect(patchCalls[3]?.ifMatch).toBe(AT_3);
  });

  it('C9b. after panel remount, unanswered B failing before undo of answered A finishes keeps the VOC held until A answers and sends A’s version', async () => {
    const confirmB = deferred<Response>();
    let persisted = v(AT_1);
    const undoA = deferred<Response>();
    installTransport({
      triage: (url) => (url.searchParams.get('tab') === 'unassigned' ? list() : list(persisted)),
      detail: () => json(detailEnvelope(VOC_1, T0, persisted)),
      patch: (_id, b) => {
        if (b.postpone_review === true) {
          persisted = v(AT_2, { review_postponed_at: AT_2 });
          return ans(AT_2, 'untriaged');
        }
        if (b.postpone_review === false) return undoA.promise;
        if (b.triage_state === 'triaged' && patchCalls.length === 2) return confirmB.promise;
        return ans(AT_4, 'triaged');
      },
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);

    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    const undoNoticeA = notices.find((n) => n.action?.label === '실행 취소');
    expect(undoNoticeA).toBeDefined();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());
    fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    await screen.findByTestId('triage-panel-column');

    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(2));

    await act(async () => undoNoticeA?.action?.onAction());
    await waitFor(() => expect(patchCalls).toHaveLength(3));
    expect(patchCalls[2]?.ifMatch).toBe(AT_2);

    // B fails first while Undo A is still unanswered -> row returns, but VOC stays held.
    await act(async () =>
      confirmB.resolve(
        json({ code: 'conflict.stale_write', message: 'conflict', detail: { current_updated_at: AT_3 } }, 409),
      ),
    );
    await screen.findByTestId('triage-panel-column');
    expect(row()).toBeInTheDocument();
    expect(btn(/확정/)).toBeDisabled();
    expect(btn(/보류/)).toBeDisabled();

    // Now Undo A answers v3 -> hold releases and next Confirm sends v3.
    persisted = v(AT_3);
    await act(async () => undoA.resolve(ans(AT_3, 'untriaged')));
    await waitFor(() => expect(btn(/확정/)).toBeEnabled(), fast);
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(4), fast);
    expect(patchCalls[3]?.ifMatch).toBe(AT_3);
  });

  it.each(['early', 'settled'] as const)(
    'C12 (%s undo). a summary undo answer drops the own record and re-reads the active detail into the summary view while the list waits',
    async (mode) => {
      const forward = deferred<Response>();
      let lists = 0;
      let detailReads = 0;
      let summaryActive = false;
      installTransport({
        triage: () => (++lists === 1 ? list(v(AT_1)) : never()),
        detail: () => {
          detailReads += 1;
          return summaryActive ? json(summaryEnvelope(VOC_1)) : json(detailEnvelope(VOC_1, T0, v(AT_1)));
        },
        patch: (_id, b) => {
          if (b.postpone_review === true) {
            return mode === 'early' ? forward.promise : ans(AT_2, 'untriaged');
          }
          summaryActive = true;
          return json(summaryEnvelope(VOC_1));
        },
      });
      mountNav(HIGH);
      await screen.findByText(`${T0} 본문`);
      const readsBeforeUndo = detailReads;

      fireEvent.click(btn(/보류/));
      await waitFor(() => expect(patchCalls).toHaveLength(1));

      if (mode === 'early') {
        await undo();
        await act(async () => forward.resolve(ans(AT_2, 'untriaged')));
      } else {
        await quiet();
        await undo();
      }

      await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
      await waitFor(() => expect(detailReads).toBeGreaterThan(readsBeforeUndo), fast);
      const panel = await screen.findByTestId('triage-panel-column');
      await within(panel).findByText(/권한 요청이 필요/);
      expect(within(panel).queryByRole('button', { name: /확정/ })).toBeNull();
      expect(within(panel).queryByText(`${T0} 본문`)).toBeNull();
    },
  );

  it('C11. a stale-write refusal on compensation clears an older-superseded own record and re-reads the detail', async () => {
    let afterConflict = false;
    let detailReads = 0;
    installTransport({
      triage: () => list(v(AT_1)),
      detail: () => {
        detailReads += 1;
        return afterConflict
          ? json(detailEnvelope(VOC_1, T0, v(AT_2, { severity: 'critical', review_postponed_at: null })))
          : json(detailEnvelope(VOC_1, T0, v(AT_1)));
      },
      patch: (_id, b) => {
        if (b.postpone_review === true) return ans(AT_3, 'untriaged');
        if (b.postpone_review === false) {
          afterConflict = true;
          return json(
            { code: 'conflict.stale_write', message: 'conflict', detail: { current_updated_at: AT_2 } },
            409,
          );
        }
        return ans(AT_4, 'triaged');
      },
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);

    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await quiet();
    const readsBeforeUndo = detailReads;

    await undo();
    await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
    await waitFor(() => expect(detailReads).toBeGreaterThan(readsBeforeUndo), fast);

    await waitFor(() => expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true'), fast);
    await waitFor(() => expect(btn(/보류/)).toBeEnabled(), fast);
    fireEvent.click(btn(/확정/));
    await waitFor(() => expect(patchCalls).toHaveLength(3), fast);
    expect(patchCalls[2]?.ifMatch).toBe(AT_2);
  });

  it.each(['succeeds', 'fails', 'is undone'] as const)(
    'C10. severity pick stays usable while the VOC’s command has no answer and is kept when it %s',
    async (outcome) => {
      const first = deferred<Response>();
      installTransport({
        triage: () => list(v(AT_1)),
        detail: () => json(detailEnvelope(VOC_1, T0, v(AT_1))),
        patch: (_id, b) => {
          if (b.postpone_review === true) return first.promise;
          return ans(AT_3, 'untriaged');
        },
      });
      mountNav(HIGH);
      await screen.findByText(`${T0} 본문`);

      fireEvent.click(btn(/보류/));
      await waitFor(() => expect(patchCalls).toHaveLength(1));
      expect(btn(/확정/)).toBeDisabled();

      // Severity picker stays usable while the same VOC's command has no answer yet.
      expect(btn(/심각/)).toBeEnabled();
      fireEvent.click(btn(/심각/));
      expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');

      if (outcome === 'succeeds') {
        await act(async () => first.resolve(ans(AT_2, 'untriaged')));
      } else if (outcome === 'fails') {
        await act(async () => first.resolve(json({ code: 'internal_error', message: 'boom' }, 500)));
      } else {
        await undo();
        await act(async () => first.resolve(ans(AT_2, 'untriaged')));
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
      }

      await waitFor(() => expect(btn(/확정/)).toBeEnabled(), fast);
      expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');
    },
  );

  it.each(['forward', 'settled undo', 'early undo'] as const)(
    'C12 (%s). a summary write answer withdraws the VOC even if both confirming reads fail',
    async (mode) => {
      const forward = deferred<Response>();
      const comp = deferred<Response>();
      let failReads = false;
      let navCountReads = 0;
      let detailFails = 0;
      let listFails = 0;
      installTransport({
        navCounts: () => {
          navCountReads += 1;
          return json({ counts: { 'voc.triage': 1 } });
        },
        triage: () => {
          if (failReads) {
            listFails += 1;
            return json({ code: 'internal_error', message: 'boom' }, 500);
          }
          return list(v(AT_1));
        },
        detail: () => {
          if (failReads) {
            detailFails += 1;
            return json({ code: 'internal_error', message: 'boom' }, 500);
          }
          return json(detailEnvelope(VOC_1, T0, v(AT_1)));
        },
        patch: (_id, b) => {
          if (b.postpone_review === true) {
            if (mode === 'forward') {
              failReads = true;
              return json(summaryEnvelope(VOC_1));
            }
            return mode === 'early undo' ? forward.promise : ans(AT_2, 'untriaged');
          }
          if (mode === 'early undo') return comp.promise;
          failReads = true;
          return json(summaryEnvelope(VOC_1));
        },
      });
      mountNav(HIGH);
      await screen.findByText(`${T0} 본문`);
      await quiet();
      let countsBeforeSummary = navCountReads;

      fireEvent.click(btn(/보류/));
      await waitFor(() => expect(patchCalls).toHaveLength(1));

      if (mode === 'settled undo') {
        await quiet();
        countsBeforeSummary = navCountReads;
        await undo();
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
      } else if (mode === 'early undo') {
        await undo();
        await act(async () => forward.resolve(ans(AT_2, 'untriaged')));
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
        await quiet();
        countsBeforeSummary = navCountReads;
        failReads = true;
        await act(async () => comp.resolve(json(summaryEnvelope(VOC_1))));
      }

      await waitFor(() => expect(detailFails).toBeGreaterThanOrEqual(2), fast);
      await waitFor(() => expect(listFails).toBeGreaterThanOrEqual(1), fast);
      await quiet();

      expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();
      expect(screen.queryByRole('button', { name: /확정/ })).toBeNull();
      expect(screen.queryByText(`${T0} 본문`)).toBeNull();
      expect(screen.queryByRole('button', { name: /VOC-101/ })).toBeNull();
      expect(navCountReads - countsBeforeSummary).toBe(1);
    },
  );

  it('C12. when the detail is read again between send and a summary answer, the summary is not applied and the re-read decides', async () => {
    const patch = deferred<Response>();
    const nextRead = deferred<Response>();
    let detailVersion = 1;
    let detailReads = 0;
    let holdNextDetail = false;
    installTransport({
      triage: () => list(v(AT_1)),
      detail: () => {
        detailReads += 1;
        if (holdNextDetail) return nextRead.promise;
        return json(
          detailEnvelope(
            VOC_1,
            detailVersion === 1 ? T0 : '갱신된 제목',
            v(detailVersion === 1 ? AT_1 : AT_2),
          ),
        );
      },
      patch: () => patch.promise,
    });
    mountNav(HIGH);
    await screen.findByText(`${T0} 본문`);
    await quiet();

    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    detailVersion = 2;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await screen.findByText('갱신된 제목 본문');

    holdNextDetail = true;
    const readsBeforeAnswer = detailReads;
    await act(async () => patch.resolve(json(summaryEnvelope(VOC_1))));
    await waitFor(() => expect(detailReads).toBeGreaterThan(readsBeforeAnswer), fast);

    expect(screen.getByText('갱신된 제목 본문')).toBeInTheDocument();
    expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();

    await act(async () => nextRead.resolve(json(summaryEnvelope(VOC_1))));
    const panel = await screen.findByTestId('triage-panel-column');
    await within(panel).findByText(/권한 요청이 필요/);
    expect(within(panel).queryByText('갱신된 제목 본문')).toBeNull();
  });

  it.each(['succeeds', 'is refused'] as const)(
    'C15. when an earlier undo compensation %s while a newer confirm is pending, the next VOC stays disabled and the newer undo still compensates',
    async (outcome) => {
      const compA = deferred<Response>();
      const confirmB = deferred<Response>();
      const vocA = listRow(VOC_1, 'VOC A', { severity: 'high', updated_at: AT_1 });
      const vocB = listRow(VOC_2, 'VOC B', { severity: 'high', updated_at: AT_1 });
      const vocC = listRow(VOC_3, 'VOC C', { severity: 'high', updated_at: AT_1 });
      const byId = new Map<string, VocListItem>([
        [VOC_1, vocA],
        [VOC_2, vocB],
        [VOC_3, vocC],
      ]);
      installTransport({
        triage: () => list(vocA, vocB, vocC),
        detail: (id) => {
          const item = byId.get(id) ?? vocA;
          return json(detailEnvelope(item.id, item.title, item));
        },
        patch: (id, body) => {
          if (id === VOC_1 && body.triage_state === 'triaged') {
            return json(flatPatchEnvelope(VOC_1, 'VOC A', { updated_at: AT_2, triage_state: 'triaged', severity: 'high' }));
          }
          if (id === VOC_1 && body.triage_state === 'untriaged') {
            return compA.promise;
          }
          if (id === VOC_2 && body.triage_state === 'triaged') {
            return confirmB.promise;
          }
          return json(flatPatchEnvelope(id, 'VOC B', { updated_at: AT_3, triage_state: 'untriaged', severity: 'high' }));
        },
      });
      mountNav(HIGH);
      await screen.findByText('VOC A 본문');

      // Confirm A and let it settle; panel advances to B.
      fireEvent.click(btn(/확정/));
      await waitFor(() => expect(patchCalls).toHaveLength(1));
      await screen.findByText('VOC B 본문');
      await quiet();

      // Undo A (compensation held).
      await undo();
      await waitFor(() => expect(patchCalls).toHaveLength(2));
      expect(patchCalls[1]?.id).toBe(VOC_1);

      // Confirm B (held); panel advances to C with C's action buttons disabled.
      fireEvent.click(btn(/확정/));
      await waitFor(() => expect(patchCalls).toHaveLength(3));
      expect(patchCalls[2]?.id).toBe(VOC_2);
      await screen.findByText('VOC C 본문');
      expect(btn(/확정/)).toBeDisabled();
      expect(btn(/보류/)).toBeDisabled();

      // Finish A's compensation (either success or refusal).
      await act(async () =>
        compA.resolve(
          outcome === 'succeeds'
            ? json(flatPatchEnvelope(VOC_1, 'VOC A', { updated_at: AT_3, triage_state: 'untriaged', severity: 'high' }))
            : json({ code: 'conflict.stale_write', message: 'conflict', detail: {} }, 409),
        ),
      );
      await quiet();

      // C's buttons stay disabled while B is still pending.
      expect(screen.getByText('VOC C 본문')).toBeInTheDocument();
      expect(btn(/확정/)).toBeDisabled();
      expect(btn(/보류/)).toBeDisabled();

      // Undo B while B is still pending, then let B's forward confirm answer.
      await undo();
      await act(async () =>
        confirmB.resolve(
          json(flatPatchEnvelope(VOC_2, 'VOC B', { updated_at: AT_2, triage_state: 'triaged', severity: 'high' })),
        ),
      );

      // B's compensating PATCH must be sent.
      await waitFor(() => expect(patchCalls).toHaveLength(4), fast);
      expect(patchCalls[3]?.id).toBe(VOC_2);
      expect(patchCalls[3]?.ifMatch).toBe(AT_2);
      expect(patchCalls[3]?.body.triage_state).toBe('untriaged');
    },
  );

  it.each(['forward', 'settled undo', 'early undo'] as const)(
    'C12 first read (%s). a summary write answer withdraws the pending VOC and its actions even when recovery fails',
    async (mode) => {
      const firstDetail = deferred<Response>();
      const forward = deferred<Response>();
      const comp = deferred<Response>();
      let detailReads = 0;
      let failReads = false;
      let detailFails = 0;
      let listFails = 0;
      let navCountReads = 0;
      installTransport({
        navCounts: () => {
          navCountReads += 1;
          return json({ counts: { 'voc.triage': 1 } });
        },
        triage: () => {
          if (failReads) {
            listFails += 1;
            return json({ code: 'internal_error', message: 'boom' }, 500);
          }
          return list(v(AT_1));
        },
        detail: () => {
          detailReads += 1;
          if (detailReads === 1) return firstDetail.promise;
          if (failReads) {
            detailFails += 1;
            return json({ code: 'internal_error', message: 'boom' }, 500);
          }
          return firstDetail.promise;
        },
        patch: (_id, b) => {
          if (b.postpone_review === true) {
            return mode === 'settled undo' ? ans(AT_2, 'untriaged') : forward.promise;
          }
          return comp.promise;
        },
      });
      mountNav(HIGH);
      await waitFor(() => expect(detailReads).toBe(1), fast);
      await screen.findByRole('button', { name: /보류/ });
      expect(row()).toBeInTheDocument();

      fireEvent.click(btn(/보류/));
      await waitFor(() => expect(patchCalls).toHaveLength(1), fast);

      let countsBeforeSummary = navCountReads;
      if (mode === 'forward') {
        fireEvent.click(btn(/심각/));
        expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');
        failReads = true;
        countsBeforeSummary = navCountReads;
        await act(async () => forward.resolve(json(summaryEnvelope(VOC_1))));
      } else if (mode === 'settled undo') {
        await quiet();
        fireEvent.click(btn(/심각/));
        expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');
        await undo();
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
        failReads = true;
        countsBeforeSummary = navCountReads;
        await act(async () => comp.resolve(json(summaryEnvelope(VOC_1))));
      } else {
        fireEvent.click(btn(/심각/));
        expect(btn(/심각/)).toHaveAttribute('aria-pressed', 'true');
        await undo();
        await act(async () => forward.resolve(ans(AT_2, 'untriaged')));
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
        failReads = true;
        countsBeforeSummary = navCountReads;
        await act(async () => comp.resolve(json(summaryEnvelope(VOC_1))));
      }

      await waitFor(() => expect(detailFails).toBeGreaterThanOrEqual(2), fast);
      await waitFor(() => expect(listFails).toBeGreaterThanOrEqual(1), fast);
      await quiet();

      expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();
      expect(screen.queryByRole('button', { name: /확정/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /보류/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /심각/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /VOC-101/ })).toBeNull();
      expect(navCountReads - countsBeforeSummary).toBe(1);
    },
  );

  it('C12 first read refused. a summary answer after the first detail read was refused is not applied', async () => {
    const firstDetail = deferred<Response>();
    const nextDetail = deferred<Response>();
    const patch = deferred<Response>();
    let detailReads = 0;
    installTransport({
      triage: () => list(v(AT_1)),
      detail: () => {
        detailReads += 1;
        return detailReads === 1 ? firstDetail.promise : nextDetail.promise;
      },
      patch: () => patch.promise,
    });
    mountNav(HIGH);
    await waitFor(() => expect(detailReads).toBe(1), fast);
    await screen.findByRole('button', { name: /보류/ });

    fireEvent.click(btn(/보류/));
    await waitFor(() => expect(patchCalls).toHaveLength(1), fast);

    await act(async () =>
      firstDetail.resolve(json({ code: 'forbidden', message: 'forbidden' }, 403)),
    );
    await waitFor(() => expect(client.getQueryState(['voc', VOC_1])?.errorUpdateCount).toBe(1), fast);

    await act(async () => patch.resolve(json(summaryEnvelope(VOC_1))));
    await quiet();

    expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
    expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();
  });

  it.each(['forward', 'compensate'] as const)(
    'C16 (%s). a valid summary carrying another VOC id is not applied, does not retry or fail the write, and leaves the selected detail intact',
    async (mode) => {
      let failReads = false;
      let detailFails = 0;
      installTransport({
        triage: () =>
          failReads ? json({ code: 'internal_error', message: 'boom' }, 500) : list(v(AT_1)),
        detail: () => {
          if (failReads) {
            detailFails += 1;
            return json({ code: 'internal_error', message: 'boom' }, 500);
          }
          return json(detailEnvelope(VOC_1, T0, v(AT_1)));
        },
        patch: (_id, b) => {
          if (b.postpone_review === true) {
            if (mode === 'forward') {
              failReads = true;
              return json(summaryEnvelope(VOC_2));
            }
            return ans(AT_2, 'untriaged');
          }
          failReads = true;
          return json(summaryEnvelope(VOC_2));
        },
      });
      mountNav(HIGH);
      await screen.findByText(`${T0} 본문`);
      await quiet();

      fireEvent.click(btn(/보류/));
      await waitFor(() => expect(patchCalls).toHaveLength(1), fast);

      if (mode === 'compensate') {
        await quiet();
        await undo();
        await waitFor(() => expect(patchCalls).toHaveLength(2), fast);
      }

      await waitFor(() => expect(detailFails).toBeGreaterThanOrEqual(2), fast);
      await quiet();

      expect(patchCalls).toHaveLength(mode === 'forward' ? 1 : 2);
      expect(notices.filter((n) => n.tone === 'error')).toEqual([]);
      const cached = client.getQueryData<{ id: string; title?: string }>(['voc', VOC_1]);
      expect(cached?.id).toBe(VOC_1);
      expect(cached?.title).toBe(T0);
      expect(screen.getByText(`${T0} 본문`)).toBeInTheDocument();
      expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();
      expect(screen.queryByText(/VOC-102/)).toBeNull();
    },
  );

  it.each(['postpone', 'undo'] as const)(
    'C16 (%s). a numeric success answer triggers a detail re-read without a write error or retry',
    async (mode) => {
      let answeredWithNumber = false;
      let detailReadsAfterAnswer = 0;
      installTransport({
        triage: () => list(v(AT_1)),
        detail: () => {
          if (answeredWithNumber) detailReadsAfterAnswer += 1;
          return json(detailEnvelope(VOC_1, T0, v(AT_1)));
        },
        patch: (_id, body) => {
          if (mode === 'undo' && body.postpone_review === true) return ans(AT_2, 'untriaged');
          answeredWithNumber = true;
          return json(42);
        },
      });
      mountNav(HIGH);
      await screen.findByText(`${T0} 본문`);

      await act(async () => fireEvent.click(btn(/보류/)));
      if (mode === 'undo') await undo();

      await quiet();
      expect(notices.filter((notice) => notice.tone === 'error')).toEqual([]);
      await waitFor(() => expect(detailReadsAfterAnswer).toBeGreaterThan(0), fast);
      expect(patchCalls.map(({ body }) => body.postpone_review)).toEqual(
        mode === 'postpone' ? [true] : [true, false],
      );
    },
  );
});
