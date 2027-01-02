import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import type { HostNotice, HostSeam } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { useJsdomRangeGeometry } from '../../../../test/realEditor';
import { TriageScreen } from '../../components/triage/TriageScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const MS_B = '10000000-0000-4000-8000-000000000002';
const VOC_1 = '10000000-0000-4000-8000-000000000101';
const VOC_2 = '10000000-0000-4000-8000-000000000102';
const VOC_B = '10000000-0000-4000-8000-000000000103';
const ME_ID = '10000000-0000-4000-8000-000000000099';
const OWNER_A = '10000000-0000-4000-8000-000000000201';
const OWNER_B = '10000000-0000-4000-8000-000000000202';
const AREA_1 = '10000000-0000-4000-8000-000000000301';
const AREA_2 = '10000000-0000-4000-8000-000000000302';
const AREA_3 = '10000000-0000-4000-8000-000000000303';
const WS_ID = '10000000-0000-4000-8000-000000000999';
const AT = '2026-11-20T00:00:00.000Z';
const AT_2 = '2026-11-20T00:05:00.000Z';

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
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: AT,
  updated_at: AT,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
  ...overrides,
});

const detailEnvelope = (
  id: string,
  title: string,
  overrides: Partial<VocListItem> = {},
): VocDetailEnvelope =>
  ({
    ...listRow(id, title, overrides),
    similar: { items: [] },
    description_rich_content: doc(`${title} 본문`),
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
  }) as unknown as VocDetailEnvelope;

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  primary_managed_system_id: MS_A,
  reporter_facing_status: 'received',
  created_at: AT,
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
    created_at: AT,
    updated_at: AT,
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
    created_at: AT,
    updated_at: AT,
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
    created_at: AT,
    updated_at: AT,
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
let patchBodies: Array<{ id: string; body: Record<string, unknown>; ifMatch: string | null }>;
let notices: HostNotice[];
let setSearchRef: ((next: Record<string, string>) => void) | null;

function mountTriage(initial: Record<string, string>) {
  function Harness() {
    const [search, set] = React.useState<Record<string, string>>(initial);
    setSearchRef = set;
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
  permissionCheck?: Responder;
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
        if (handlers.permissionCheck) return handlers.permissionCheck(url, init);
        return json({ state: 'approved', decision: { allow: true } });
      }
      if (url.pathname === '/me/permissions/scope')
        return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A, MS_B] } });
      if (url.pathname === '/nav/counts') return json({ counts: { 'voc.triage': 2 } });
      if (url.pathname === '/vocs') {
        if (handlers.triage) return handlers.triage(url, init);
        return json({
          items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC', { severity: 'low', owner_user_id: OWNER_B, analytics_area_id: AREA_3 })],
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
          patchBodies.push({ id: matchedId, body: parsed, ifMatch });
          if (handlers.patch) return handlers.patch(matchedId, parsed, ifMatch);
          return json(
            detailEnvelope(matchedId, matchedId === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC', {
              updated_at: '2026-11-20T00:01:00.000Z',
              triage_state: parsed.postpone_review ? 'untriaged' : 'triaged',
              review_postponed_at: parsed.postpone_review ? '2026-11-20T00:01:00.000Z' : null,
            }),
          );
        }
        if (handlers.detail) return handlers.detail(matchedId, url, init);
        return json(
          detailEnvelope(matchedId, matchedId === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'),
        );
      }
      if (url.pathname.endsWith('/recommendations'))
        return json({ available: false, reason: 'provider_disabled', items: [] });
      if (url.pathname.endsWith('/conversation'))
        return json({ items: [], page: { has_more: false } });
      if (url.pathname.startsWith('/actors')) return json({ actors: ACTORS });
      if (url.pathname.startsWith('/managed-systems'))
        return json({
          items: [
            { id: MS_A, name: '시스템 A', slug: 'sys-a', archived_at: null },
            { id: MS_B, name: '시스템 B', slug: 'sys-b', archived_at: null },
          ],
        });
      if (url.pathname.startsWith('/analytics-areas'))
        return json({ items: AREAS, total: AREAS.length });
      return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
    }),
  );
}

beforeEach(() => {
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  patchBodies = [];
  notices = [];
  setSearchRef = null;
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('triage panel keeps picked values per VOC across queue changes', () => {
  useJsdomRangeGeometry();

  it.each([
    { field: 'severity', reopen: 'selection' },
    { field: 'severity', reopen: 'url' },
    { field: 'owner', reopen: 'selection' },
    { field: 'owner', reopen: 'url' },
    { field: 'area', reopen: 'selection' },
    { field: 'area', reopen: 'url' },
  ] as const)(
    'keeps picked $field when VOC leaves and reopens by $reopen, without leaking to the next VOC',
    async ({ field, reopen }) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', {
        severity: 'medium',
        owner_user_id: null,
        analytics_area_id: AREA_1,
      });
      const voc2 = listRow(VOC_2, '두 번째 VOC', {
        severity: 'low',
        owner_user_id: OWNER_B,
        analytics_area_id: AREA_3,
      });
      let rows: VocListItem[] = [voc1, voc2];

      installTransport({
        triage: () => json({ items: rows, page: { has_more: false } }),
        detail: (id) =>
          json(
            id === VOC_1
              ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
              : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
          ),
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      let panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');
      await within(panel).findByRole('button', { name: /담당자 A/ });
      await within(panel).findByTestId('triage-aa-picker');

      if (field === 'severity') {
        fireEvent.click(within(panel).getByRole('button', { name: '높음' }));
        expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');
      } else if (field === 'owner') {
        fireEvent.click(within(panel).getByRole('button', { name: /담당자 A/ }));
        expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
      } else {
        fireEvent.click(within(panel).getByRole('radio', { name: '영역 B' }));
        expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'on');
      }

      // The selection is missing until the operator opens VOC_2.
      rows = [voc2];
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      });
      await screen.findByTestId('triage-deeplink-missing');
      fireEvent.click(within(screen.getByRole('tabpanel')).getByText('두 번째 VOC'));
      await screen.findByText('두 번째 VOC 본문');
      panel = screen.getByTestId('triage-panel-column');
      expect(within(panel).getByRole('button', { name: '낮음' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'false');
      expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'false');
      expect(within(panel).getByRole('radio', { name: '영역 C' })).toHaveAttribute('data-state', 'on');
      expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'off');

      // Reopen VOC_1 by selection (click row) or by URL.
      rows = [voc2, voc1];
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      });

      if (reopen === 'selection') {
        // First click VOC_2 so VOC_1 is not pinned by URL, then click VOC_1.
        const queue = screen.getByRole('tabpanel');
        fireEvent.click(within(queue).getByText('두 번째 VOC'));
        await screen.findByText('두 번째 VOC 본문');
        fireEvent.click(within(queue).getByText('첫 번째 VOC'));
      } else {
        act(() => {
          setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
        });
      }

      await screen.findByText('첫 번째 VOC 본문');
      if (field === 'severity') {
        expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');
      } else if (field === 'owner') {
        expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
      } else {
        expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'on');
      }

      fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
      await waitFor(() => expect(patchBodies.some((p) => p.id === VOC_1)).toBe(true));
      const sent = patchBodies.find((p) => p.id === VOC_1)?.body;
      if (field === 'severity') {
        expect(sent?.severity).toBe('high');
      } else if (field === 'owner') {
        expect(sent?.owner_user_id).toBe(OWNER_A);
      } else {
        expect(sent?.analytics_area_id).toBe(AREA_2);
      }
    },
  );

  it('keeps picked values when no other row is left and the panel unmounts in between', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
    let rows: VocListItem[] = [voc1];

    installTransport({
      triage: () => json({ items: rows, page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    rows = [];
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    rows = [voc1];
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    const reopenedPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(reopenedPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies.some((p) => p.id === VOC_1)).toBe(true));
    expect(patchBodies.find((p) => p.id === VOC_1)?.body.severity).toBe('critical');
  });

  it('shows a colleague change to untouched fields after reopening without counting or overwriting them', async () => {
    let voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
      analytics_area_id: AREA_1,
    });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
    let rows: VocListItem[] = [voc1, voc2];

    installTransport({
      triage: () => json({ items: rows, page: { has_more: false } }),
      detail: (id) =>
        json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        ),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const originalPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(originalPanel).findByRole('button', { name: /담당자 B/ });
    await within(originalPanel).findByTestId('triage-aa-picker');

    // Touch only severity.
    fireEvent.click(within(originalPanel).getByRole('button', { name: '심각' }));

    // Leave queue briefly while colleague updates owner and analytics area.
    rows = [voc2];
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    await screen.findByTestId('triage-deeplink-missing');

    voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: OWNER_B,
      analytics_area_id: AREA_2,
    });
    rows = [voc1, voc2];
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    await screen.findByText('첫 번째 VOC 본문');

    const panel = screen.getByTestId('triage-panel-column');
    // Picked severity stays; colleague's owner and area show as current saved values.
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('radio', { name: '영역 B' })).toHaveAttribute('data-state', 'on');

    // Summary card lists only severity as changed, not owner or analytics area.
    const summarySection = within(panel).getByTestId('summary-reporter-status').parentElement as HTMLElement;
    expect(within(summarySection).getByText('심각도')).toBeInTheDocument();
    expect(within(summarySection).queryByText('담당자')).toBeNull();
    expect(within(summarySection).queryByText('분석 영역')).toBeNull();

    // Confirm sends picked severity + colleague's untouched owner & area.
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies.some((p) => p.id === VOC_1)).toBe(true));
    expect(patchBodies.find((p) => p.id === VOC_1)?.body).toMatchObject({
      severity: 'critical',
      owner_user_id: OWNER_B,
      owner_team_id: null,
      analytics_area_id: AREA_2,
    });
  });

  it.each([
    { command: 'confirm', undo: false },
    { command: 'postpone', undo: false },
    { command: 'confirm', undo: true },
    { command: 'postpone', undo: true },
  ] as const)(
    'clears picked values after $command (undo=$undo) so saved values show on reopen',
    async ({ command, undo }) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', {
        severity: 'medium',
        reporter_facing_status: 'reviewing',
      });
      const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
      let rows: VocListItem[] = [voc1, voc2];

      installTransport({
        triage: () => json({ items: rows, page: { has_more: false } }),
        detail: (id) =>
          json(
            id === VOC_1
              ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
              : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
          ),
        patch: (id, body) => {
          if (id === VOC_1) {
            const isCompensate = body.triage_state === 'untriaged' || body.postpone_review === false;
            rows = isCompensate ? [voc1, voc2] : [voc2];
          }
          return json(
            detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC', {
              updated_at: '2026-11-20T00:01:00.000Z',
              triage_state: body.postpone_review ? 'untriaged' : 'triaged',
              review_postponed_at: body.postpone_review ? '2026-11-20T00:01:00.000Z' : null,
            }),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');

      fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

      if (command === 'confirm') {
        fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
      } else {
        fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
      }
      await screen.findByText('두 번째 VOC 본문');
      await waitFor(() => expect(patchBodies.some((p) => p.id === VOC_1)).toBe(true));

      if (undo) {
        const undoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
        expect(undoNotice).toBeDefined();
        await act(async () => {
          undoNotice?.action?.onAction();
        });
        await waitFor(() =>
          expect(patchBodies.filter((p) => p.id === VOC_1).length).toBeGreaterThanOrEqual(2),
        );
      } else {
        // Wait for the post-mutation refetch (without VOC_1) to settle and expire the exclusion.
        await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));
        rows = [voc1, voc2];
        await act(async () => {
          await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
        });
      }

      // Reopen VOC_1 by URL (with saved severity 'medium').
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      });

      await screen.findByText('첫 번째 VOC 본문');
      expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
    },
  );

  it.each(['summary', '403', '404'] as const)(
    'drops picked values when detail answers %s so saved values show when readable again',
    async (outcome) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
      const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
      let detailMode: 'readable' | 'summary' | '403' | '404' = 'readable';

      installTransport({
        triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
        detail: (id) => {
          if (id === VOC_1 && detailMode === 'summary') return json(summaryEnvelope(VOC_1));
          if (id === VOC_1 && detailMode === '403')
            return json({ code: 'permission.denied', message: 'forbidden' }, 403);
          if (id === VOC_1 && detailMode === '404')
            return json({ code: 'not_found.record', message: 'not found' }, 404);
          return json(
            id === VOC_1
              ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
              : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');

      fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

      detailMode = outcome;
      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });

      if (outcome === 'summary') {
        await within(panel).findByText(/권한 요청이 필요/);
      } else {
        await screen.findByTestId('triage-deeplink-missing');
        expect(screen.queryByText('두 번째 VOC 본문')).toBeNull();
      }

      // Readable again: refetch queue and detail, reopen VOC_1 -> saved 'medium' shows.
      detailMode = 'readable';
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });
      await screen.findByText('첫 번째 VOC 본문');

      const reopenedPanel = screen.getByTestId('triage-panel-column');
      expect(within(reopenedPanel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
    },
  );

  it('drops all picked values when leaving the triage screen and coming back', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) =>
        json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        ),
    });

    const first = mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    first.unmount();

    // Come back to triage screen with the same QueryClient.
    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panelAgain = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    expect(within(panelAgain).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panelAgain).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps a picked value across an ordinary re-read of the same VOC', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) =>
        json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        ),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps picked values across a cold Managed System switch while never showing them on the other system', async () => {
    const vocA = listRow(VOC_1, '시스템 A VOC', {
      primary_managed_system_id: MS_A,
      severity: 'medium',
    });
    const vocB = listRow(VOC_B, '시스템 B VOC', {
      primary_managed_system_id: MS_B,
      severity: 'low',
    });
    let resolveBCheck!: (res: Response) => void;
    const bCheckPromise = new Promise<Response>((resolve) => {
      resolveBCheck = resolve;
    });

    installTransport({
      permissionCheck: (url) => {
        if (url.searchParams.get('managed_system_id') === MS_B) return bCheckPromise;
        return json({ state: 'approved', decision: { allow: true } });
      },
      triage: (url) => {
        const ms = url.searchParams.get('managed_system_id');
        return json({
          items: ms === MS_B ? [vocB] : [vocA],
          page: { has_more: false },
        });
      },
      detail: (id) =>
        json(
          id === VOC_B
            ? detailEnvelope(VOC_B, '시스템 B VOC', vocB)
            : detailEnvelope(VOC_1, '시스템 A VOC', vocA),
        ),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panelA = await screen.findByTestId('triage-panel-column');
    await screen.findByText('시스템 A VOC 본문');

    fireEvent.click(within(panelA).getByRole('button', { name: '심각' }));
    expect(within(panelA).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    // Switch to MS_B whose permission check is held (cold key): loading view shows, nothing of the panel shows.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_B });
    });
    await screen.findByText('불러오는 중…');
    expect(screen.queryByTestId('triage-panel-column')).toBeNull();

    // Allow MS_B: MS_B's VOC opens with its own saved severity, never MS_A's pick.
    resolveBCheck(json({ state: 'approved', decision: { allow: true } }));
    const panelB = await screen.findByTestId('triage-panel-column');
    await screen.findByText('시스템 B VOC 본문');
    expect(within(panelB).getByRole('button', { name: '낮음' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panelB).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');

    // Return to MS_A: picked severity is still there.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    });
    const panelAReturn = await screen.findByTestId('triage-panel-column');
    await screen.findByText('시스템 A VOC 본문');
    expect(within(panelAReturn).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('drops picked values when the triage permission check answers not allowed in between', async () => {
    const vocA = listRow(VOC_1, '시스템 A VOC', {
      primary_managed_system_id: MS_A,
      severity: 'medium',
    });
    let allowA = true;

    installTransport({
      permissionCheck: () =>
        allowA
          ? json({ state: 'approved', decision: { allow: true } })
          : json({ state: 'rejected', decision: { allow: false } }),
      triage: () => json({ items: [vocA], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '시스템 A VOC', vocA)),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('시스템 A VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    allowA = false;
    await act(async () => {
      await client.refetchQueries({ type: 'active' });
    });
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    allowA = true;
    await act(async () => {
      await client.refetchQueries({ type: 'active' });
    });
    const panelAgain = await screen.findByTestId('triage-panel-column');
    await screen.findByText('시스템 A VOC 본문');
    expect(within(panelAgain).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panelAgain).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('drops picked values when another person is signed in on the open screen', async () => {
    installTransport({});
    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      client.setQueryData(['me'], { ...SESSION, actor: { ...SESSION.actor, id: OWNER_B } });
    });

    await waitFor(() =>
      expect(within(screen.getByTestId('triage-panel-column')).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('restores picked values on singleton postpone 409 in the unassigned tab', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () => json({ code: 'conflict.stale_write', message: 'stale' }, 409),
    });

    mountTriage({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true));

    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('restores picked values after confirm 409 when panel moved on and sends the refreshed If-Match on retry', async () => {
    let voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      updated_at: AT,
      reporter_facing_status: 'reviewing',
    });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
    let resolveFirstPatch!: (res: Response) => void;
    let patchCount = 0;

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) =>
        json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        ),
      patch: (id) => {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPatch = resolve;
          });
        }
        return json(
          detailEnvelope(id, '첫 번째 VOC', {
            ...voc1,
            triage_state: 'triaged',
            updated_at: '2026-11-20T00:06:00.000Z',
          }),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));

    // Panel moved on to VOC_2 while confirm is in flight.
    await screen.findByText('두 번째 VOC 본문');
    expect(within(panel).getByRole('button', { name: '낮음' })).toHaveAttribute('aria-pressed', 'true');

    // Server now has newer updated_at and refuses the first confirm with 409.
    voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      updated_at: AT_2,
      reporter_facing_status: 'reviewing',
    });
    resolveFirstPatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));

    // VOC_1 reopens with the pick intact and the queue re-read with AT_2.
    await screen.findByText('첫 번째 VOC 본문');
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    // Confirm again: sends the kept pick with the refreshed If-Match.
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies.filter((p) => p.id === VOC_1)).toHaveLength(2));
    expect(patchBodies[1]?.body.severity).toBe('critical');
    expect(patchBodies[1]?.ifMatch).toBe(AT_2);
  });

  it('keeps a field picked between a command and its 409 refusal while giving back untouched taken fields', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
    });
    let resolvePatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(panel).findByRole('button', { name: /담당자 A/ });

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /담당자 A/ }));

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));

    // While postpone is in flight, pick a different owner (severity picker is disabled while submitting).
    fireEvent.click(within(panel).getByRole('button', { name: /담당자 B/ }));
    expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');

    resolvePatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() => expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true));

    // Later owner pick stays; untouched severity pick from before the command is given back.
    expect(within(panel).getByRole('button', { name: /담당자 B/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'false');
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not give back taken values on 409 when a summary arrived in between', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
    let detailMode: 'readable' | 'summary' = 'readable';
    let resolvePatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) => {
        if (id === VOC_1 && detailMode === 'summary') return json(summaryEnvelope(VOC_1));
        return json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        );
      },
      patch: () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));

    // Summary arrives before the 409 refusal, then access returns before the 409 settles.
    detailMode = 'summary';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    detailMode = 'readable';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    resolvePatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() => expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true));

    // Reopening VOC_1 shows saved values, not the pick dropped by the summary.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    });
    await screen.findByText('첫 번째 VOC 본문');
    const reopenedPanel = screen.getByTestId('triage-panel-column');
    expect(within(reopenedPanel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
  });

  it.each(['confirm', 'postpone'] as const)(
    'leaves a later pick intact when pressing the first notice undo after %s',
    async (command) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', {
        severity: 'medium',
        reporter_facing_status: 'reviewing',
      });
      let rows: VocListItem[] = [voc1];

      installTransport({
        triage: () => json({ items: rows, page: { has_more: false } }),
        detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
        patch: (id, body) => {
          const isCompensate = body.triage_state === 'untriaged' || body.postpone_review === false;
          rows = isCompensate ? [voc1] : [];
          return json(
            detailEnvelope(id, '첫 번째 VOC', {
              updated_at: '2026-11-20T00:01:00.000Z',
              triage_state: body.postpone_review ? 'untriaged' : 'triaged',
              review_postponed_at: body.postpone_review ? '2026-11-20T00:01:00.000Z' : null,
            }),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');

      fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
      if (command === 'confirm') {
        fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
      } else {
        fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
      }
      await waitFor(() => expect(patchBodies).toHaveLength(1));
      await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));
      const firstUndoNotice = [...notices].reverse().find((n) => n.action?.label === '실행 취소');
      expect(firstUndoNotice).toBeDefined();

      // Reopen the same VOC and make a later pick.
      rows = [voc1];
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      });
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      });
      const reopenedPanel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');
      fireEvent.click(within(reopenedPanel).getByRole('button', { name: '높음' }));
      expect(within(reopenedPanel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');

      // Press the first notice's undo: the later pick stays.
      await act(async () => {
        firstUndoNotice?.action?.onAction();
      });
      await waitFor(() => expect(patchBodies.length).toBeGreaterThanOrEqual(2));

      const panelAfterUndo = screen.getByTestId('triage-panel-column');
      expect(within(panelAfterUndo).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panelAfterUndo).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
    },
  );

  it.each(['summary', '403', '404'] as const)(
    'drops picked values when detail settles as %s while another Managed System loading view is up and becomes readable before return',
    async (outcome) => {
      const vocA = listRow(VOC_1, '시스템 A VOC', {
        primary_managed_system_id: MS_A,
        severity: 'medium',
      });
      const vocB = listRow(VOC_B, '시스템 B VOC', {
        primary_managed_system_id: MS_B,
        severity: 'low',
      });
      let detailMode: 'readable' | 'summary' | '403' | '404' = 'readable';
      let resolveBCheck!: (res: Response) => void;
      const bCheckPromise = new Promise<Response>((resolve) => {
        resolveBCheck = resolve;
      });

      installTransport({
        permissionCheck: (url) => {
          if (url.searchParams.get('managed_system_id') === MS_B) return bCheckPromise;
          return json({ state: 'approved', decision: { allow: true } });
        },
        triage: (url) => {
          const ms = url.searchParams.get('managed_system_id');
          return json({
            items: ms === MS_B ? [vocB] : [vocA],
            page: { has_more: false },
          });
        },
        detail: (id) => {
          if (id === VOC_1 && detailMode === 'summary') return json(summaryEnvelope(VOC_1));
          if (id === VOC_1 && detailMode === '403')
            return json({ code: 'permission.denied', message: 'forbidden' }, 403);
          if (id === VOC_1 && detailMode === '404')
            return json({ code: 'not_found.record', message: 'not found' }, 404);
          return json(
            id === VOC_B
              ? detailEnvelope(VOC_B, '시스템 B VOC', vocB)
              : detailEnvelope(VOC_1, '시스템 A VOC', vocA),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panelA = await screen.findByTestId('triage-panel-column');
      await screen.findByText('시스템 A VOC 본문');

      fireEvent.click(within(panelA).getByRole('button', { name: '심각' }));
      expect(within(panelA).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

      // Go to MS_B whose permission check is held: loading view unmounts VocTriageScreen.
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_B });
      });
      await screen.findByText('불러오는 중…');
      expect(screen.queryByTestId('triage-panel-column')).toBeNull();

      // Meanwhile A's VOC detail ends in summary / 403 / 404, then becomes readable again before returning.
      detailMode = outcome;
      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });
      detailMode = 'readable';
      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });

      // Return to MS_A when detail is readable again: saved values must show.
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      });
      const panelAReturn = await screen.findByTestId('triage-panel-column');
      await screen.findByText('시스템 A VOC 본문');
      expect(within(panelAReturn).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panelAReturn).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');

      // Settle held promise to avoid dangling handles.
      resolveBCheck(json({ state: 'approved', decision: { allow: true } }));
    },
  );

  it.each(['summary', '403', '404'] as const)(
    'drops picked values when detail settles as %s and is replaced by readable before the component draws',
    async (outcome) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
      const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
      let detailMode: 'readable' | 'summary' | '403' | '404' = 'readable';

      installTransport({
        triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
        detail: (id) => {
          if (id === VOC_1 && detailMode === 'summary') return json(summaryEnvelope(VOC_1));
          if (id === VOC_1 && detailMode === '403')
            return json({ code: 'permission.denied', message: 'forbidden' }, 403);
          if (id === VOC_1 && detailMode === '404')
            return json({ code: 'not_found.record', message: 'not found' }, 404);
          return json(
            id === VOC_1
              ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
              : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const panel = await screen.findByTestId('triage-panel-column');
      await screen.findByText('첫 번째 VOC 본문');

      fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

      // Move to VOC_2 so VOC_1's detail is not observed by the panel, then settle VOC_1 as summary/403/404 and readable again before reopening.
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_2 });
      });
      await screen.findByText('두 번째 VOC 본문');

      await act(async () => {
        detailMode = outcome;
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
        detailMode = 'readable';
        await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });

      // Reopen VOC_1: saved values must show.
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      });
      act(() => {
        setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      });
      await screen.findByText('첫 번째 VOC 본문');
      const reopenedPanel = screen.getByTestId('triage-panel-column');
      expect(within(reopenedPanel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'false');
    },
  );

  it('does not drop a pick made after a previously refused VOC becomes readable again', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
    let detailMode: 'readable' | '403' = '403';

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) => {
        if (id === VOC_1 && detailMode === '403')
          return json({ code: 'permission.denied', message: 'forbidden' }, 403);
        return json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        );
      },
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    // The initial refusal removes VOC_1 without changing the selection.
    await screen.findByTestId('triage-deeplink-missing');

    // VOC_1 becomes readable again.
    detailMode = 'readable';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    });
    await screen.findByText('첫 번째 VOC 본문');

    const panel = screen.getByTestId('triage-panel-column');
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    // Ordinary re-read keeps the new pick.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('holds a second confirm on another tab while the first confirm has no answer yet, and discards its pick once accepted', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
      reporter_facing_status: 'reviewing',
    });
    let resolveFirstPatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () =>
        new Promise<Response>((resolve) => {
          resolveFirstPatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    // First confirm with picked severity; hold its answer. Panel unmounts because queue is empty.
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    // Reopen the same VOC on another tab while the first confirm is unanswered:
    // picks stay usable, but Confirm is held and sends no second PATCH.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    });
    const secondPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(secondPanel).findByRole('button', { name: /담당자 A/ });
    fireEvent.click(within(secondPanel).getByRole('button', { name: /담당자 A/ }));
    const confirmBtn = within(secondPanel).getByRole('button', { name: /확정/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(patchBodies).toHaveLength(1);

    // Accept the first confirm: the hold ends and the first confirm's taken severity is discarded.
    resolveFirstPatch(
      json(
        detailEnvelope(VOC_1, '첫 번째 VOC', {
          ...voc1,
          severity: 'critical',
          triage_state: 'triaged',
          updated_at: AT_2,
        }),
      ),
    );
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    expect(within(secondPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(secondPanel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps a field picked while a first confirm is held, then restores untouched taken fields on 409 so a second confirm can run', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
      reporter_facing_status: 'reviewing',
    });
    let resolveFirstPatch!: (res: Response) => void;
    let resolveSecondPatch!: (res: Response) => void;
    let patchCount = 0;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () => {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPatch = resolve;
          });
        }
        return new Promise<Response>((resolve) => {
          resolveSecondPatch = resolve;
        });
      },
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    // First confirm with picked severity; hold its answer.
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    // Reopen VOC_1, pick owner while Confirm is held.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    });
    const secondPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(secondPanel).findByRole('button', { name: /담당자 A/ });
    fireEvent.click(within(secondPanel).getByRole('button', { name: /담당자 A/ }));
    expect(within(secondPanel).getByRole('button', { name: /확정/ })).toBeDisabled();
    fireEvent.click(within(secondPanel).getByRole('button', { name: /확정/ }));
    expect(patchBodies).toHaveLength(1);

    // First confirm is refused with 409: hold ends, owner pick stays, taken severity comes back.
    resolveFirstPatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() =>
      expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true),
    );
    await waitFor(() => expect(within(secondPanel).getByRole('button', { name: /확정/ })).toBeEnabled());
    expect(within(secondPanel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(secondPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

    // Second confirm can now run and when refused with 409 restores its own taken picks.
    fireEvent.click(within(secondPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(2));
    resolveSecondPatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() =>
      expect(notices.filter((n) => n.tone === 'error' || n.tone === 'warning').length).toBeGreaterThanOrEqual(2),
    );
    const reopenedPanel = await screen.findByTestId('triage-panel-column');
    expect(within(reopenedPanel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('holds confirm on another tab with no new pick until the first confirm answers', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      reporter_facing_status: 'reviewing',
    });
    let resolveFirstPatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () =>
        new Promise<Response>((resolve) => {
          resolveFirstPatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    // Reopen VOC_1 with no new picks: Confirm stays held until the first confirm answers.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    });
    const secondPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    expect(within(secondPanel).getByRole('button', { name: /확정/ })).toBeDisabled();
    fireEvent.click(within(secondPanel).getByRole('button', { name: /확정/ }));
    expect(patchBodies).toHaveLength(1);

    // First confirm answers: reopening shows the answered saved severity without leaking kept picks.
    resolveFirstPatch(
      json(
        detailEnvelope(VOC_1, '첫 번째 VOC', {
          ...voc1,
          severity: 'critical',
          triage_state: 'triaged',
          updated_at: AT_2,
        }),
      ),
    );
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));

    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    });
    const reopenedPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });

  it.each(['403', '404'] as const)(
    'does not drop a pick when a previously %s-refused VOC is left before its next detail read answers',
    async (refusal) => {
      const voc1 = listRow(VOC_1, '첫 번째 VOC', { severity: 'medium' });
      const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
      let detailMode: '403' | '404' | 'held' | 'readable' = refusal;
      let heldDetailStarted = false;

      installTransport({
        triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
        detail: (id) => {
          if (id === VOC_1 && detailMode === '403')
            return json({ code: 'permission.denied', message: 'forbidden' }, 403);
          if (id === VOC_1 && detailMode === '404')
            return json({ code: 'not_found.record', message: 'not found' }, 404);
          if (id === VOC_1 && detailMode === 'held') {
            heldDetailStarted = true;
            return new Promise<Response>(() => {});
          }
          return json(
            id === VOC_1
              ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
              : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
          );
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      // The initial refusal removes VOC_1 without changing the selection.
      await screen.findByTestId('triage-deeplink-missing');

      // Access returns and a queue read brings VOC_1's row back; its next detail read is held.
      detailMode = 'held';
      await act(async () => {
        await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      });

      const queue = screen.getByRole('tabpanel');
      fireEvent.click(await within(queue).findByText('첫 번째 VOC'));
      await waitFor(() => expect(heldDetailStarted).toBe(true));

      const panel = screen.getByTestId('triage-panel-column');
      fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');

      // Move to VOC_2 before VOC_1's detail answers (cancelling VOC_1's detail read) and pick on VOC_2.
      fireEvent.click(within(queue).getByText('두 번째 VOC'));
      await screen.findByText('두 번째 VOC 본문');
      fireEvent.click(within(panel).getByRole('button', { name: '높음' }));
      expect(within(panel).getByRole('button', { name: '높음' })).toHaveAttribute('aria-pressed', 'true');

      // VOC_1 is now readable; opening it again still shows its pick.
      detailMode = 'readable';
      fireEvent.click(within(queue).getByText('첫 번째 VOC'));
      await screen.findByText('첫 번째 VOC 본문');
      expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
    },
  );

  it('gives back a pick on 409 when confirming a previously refused VOC before its next detail read answers', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      reporter_facing_status: 'reviewing',
    });
    const voc2 = listRow(VOC_2, '두 번째 VOC', { severity: 'low' });
    let detailMode: '403' | 'held' | 'readable' = '403';
    let heldDetailStarted = false;
    let resolvePatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1, voc2], page: { has_more: false } }),
      detail: (id) => {
        if (id === VOC_1 && detailMode === '403')
          return json({ code: 'permission.denied', message: 'forbidden' }, 403);
        if (id === VOC_1 && detailMode === 'held') {
          heldDetailStarted = true;
          return new Promise<Response>(() => {});
        }
        return json(
          id === VOC_1
            ? detailEnvelope(VOC_1, '첫 번째 VOC', voc1)
            : detailEnvelope(VOC_2, '두 번째 VOC', voc2),
        );
      },
      patch: () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    await screen.findByTestId('triage-deeplink-missing');

    detailMode = 'held';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });

    const queue = screen.getByRole('tabpanel');
    fireEvent.click(await within(queue).findByText('첫 번째 VOC'));
    await waitFor(() => expect(heldDetailStarted).toBe(true));

    const panel = screen.getByTestId('triage-panel-column');
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));

    // Confirm advances to VOC_2, cancelling VOC_1's held detail read.
    await screen.findByText('두 번째 VOC 본문');
    await waitFor(() => expect(patchBodies).toHaveLength(1));

    // VOC_1 becomes readable and the confirm is refused with 409: the pick is given back.
    detailMode = 'readable';
    resolvePatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));

    await screen.findByText('첫 번째 VOC 본문');
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps (미지정) set back during a held postpone on 409 while giving back the other taken field', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
    });
    let resolvePatch!: (res: Response) => void;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        }),
    });

    mountTriage({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(panel).findByRole('button', { name: /담당자 A/ });

    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /담당자 A/ }));

    fireEvent.click(within(panel).getByRole('button', { name: /보류/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));

    // While postpone is in flight, set owner back to (미지정).
    fireEvent.click(within(panel).getByRole('button', { name: '(미지정)' }));
    expect(within(panel).getByRole('button', { name: '(미지정)' })).toHaveAttribute('aria-pressed', 'true');

    resolvePatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() => expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true));

    // (미지정) stays; untouched severity pick from before the command comes back.
    expect(within(panel).getByRole('button', { name: '(미지정)' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'false');
    expect(within(panel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: '중간' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('prevents a second in-flight confirm while the first confirm has no answer, then accepts a subsequent confirm cleanly', async () => {
    const voc1 = listRow(VOC_1, '첫 번째 VOC', {
      severity: 'medium',
      owner_user_id: null,
      reporter_facing_status: 'reviewing',
    });
    let resolveFirstPatch!: (res: Response) => void;
    let resolveSecondPatch!: (res: Response) => void;
    let patchCount = 0;

    installTransport({
      triage: () => json({ items: [voc1], page: { has_more: false } }),
      detail: () => json(detailEnvelope(VOC_1, '첫 번째 VOC', voc1)),
      patch: () => {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPatch = resolve;
          });
        }
        return new Promise<Response>((resolve) => {
          resolveSecondPatch = resolve;
        });
      },
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const panel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');

    // First confirm takes severity; hold its answer.
    fireEvent.click(within(panel).getByRole('button', { name: '심각' }));
    fireEvent.click(within(panel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('triage-panel-column')).toBeNull());

    // Reopen VOC_1, pick owner: Confirm is held while the first confirm is unanswered.
    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'unassigned', managedSystem: MS_A, selected: VOC_1 });
    });
    const secondPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    await within(secondPanel).findByRole('button', { name: /담당자 A/ });
    fireEvent.click(within(secondPanel).getByRole('button', { name: /담당자 A/ }));
    expect(within(secondPanel).getByRole('button', { name: /확정/ })).toBeDisabled();
    fireEvent.click(within(secondPanel).getByRole('button', { name: /확정/ }));
    expect(patchBodies).toHaveLength(1);

    // First confirm fails with 409: hold ends so the second confirm can be sent.
    resolveFirstPatch(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    await waitFor(() => expect(notices.some((n) => n.tone === 'error' || n.tone === 'warning')).toBe(true));
    await waitFor(() => expect(within(secondPanel).getByRole('button', { name: /확정/ })).toBeEnabled());

    fireEvent.click(within(secondPanel).getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(patchBodies).toHaveLength(2));

    // Second confirm succeeds: reopening shows its saved values with no leftover kept picks.
    resolveSecondPatch(
      json(
        detailEnvelope(VOC_1, '첫 번째 VOC', {
          ...voc1,
          owner_user_id: OWNER_A,
          severity: 'critical',
          triage_state: 'triaged',
          updated_at: AT_2,
        }),
      ),
    );
    await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));

    act(() => {
      setSearchRef?.({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    });
    const reopenedPanel = await screen.findByTestId('triage-panel-column');
    await screen.findByText('첫 번째 VOC 본문');
    expect(within(reopenedPanel).getByRole('button', { name: /담당자 A/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(reopenedPanel).getByRole('button', { name: '심각' })).toHaveAttribute('aria-pressed', 'true');
  });
});
