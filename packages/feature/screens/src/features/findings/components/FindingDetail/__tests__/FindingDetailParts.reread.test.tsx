// FindingDetailParts.reread.test.tsx — #5016 first surface: Finding record.
// Runs the real Finding detail hooks + FullFindingDetail against a scripted fetch:
// - 200 -> 503 keeps content, document title and typed text, shows exactly one RereadFailedNotice, and recovers on retry;
// - action gates stay raw ("what is allowed stays the same");
// - 409 -> 503 withdraws the cached answer on 409 so a subsequent 503 never restores withdrawn content.

import type {
  EvidenceHighlightDto,
  FindingDto,
  ListEntityLinksResponse,
  VocClusterDto,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type HostLinkProps,
  type HostSeam,
  HostSeamProvider,
} from '../../../../../lib/host/host-seam';
import { type UseFindingDetailPartsArgs, useFindingDetailParts } from '../FindingDetailParts';

const FINDING_ID = '10000000-0000-0000-0000-000000000001';
const WORKSPACE_ID = '90000000-0000-0000-0000-000000000009';
const SYSTEM_ID = '30000000-0000-0000-0000-000000000003';
const ACTOR_ID = '40000000-0000-0000-0000-000000000004';
const CLUSTER_ID = '70000000-0000-7000-8000-000000000007';
const HIGHLIGHT_ID = '60000000-0000-0000-0000-000000000006';
const TASK_REQ_ID = '80000000-0000-0000-0000-000000000008';

const FINDING_DTO: FindingDto = {
  id: FINDING_ID,
  workspace_id: WORKSPACE_ID,
  display_id: 'FIN-179',
  primary_managed_system_id: SYSTEM_ID,
  title: '리포트 속도 저하',
  summary: '쿼리 플랜 개선 필요',
  source_type: 'voc_cluster',
  source_id: CLUSTER_ID,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 1,
  severity: 'high',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: null,
  linked_milestone_id: null,
  created_by: ACTOR_ID,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

const CLUSTER_DTO: VocClusterDto = {
  id: CLUSTER_ID,
  workspace_id: WORKSPACE_ID,
  display_id: 'CLU-9001',
  title: '결제 실패 클러스터',
  summary: null,
  status: 'confirmed',
  primary_managed_system_id: SYSTEM_ID,
  created_by: ACTOR_ID,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  member_count: 2,
};

const HIGHLIGHT_DTO: EvidenceHighlightDto = {
  id: HIGHLIGHT_ID,
  finding_id: FINDING_ID,
  workspace_id: WORKSPACE_ID,
  primary_managed_system_id: SYSTEM_ID,
  analytics_area_id: null,
  source_type: 'note',
  source_id: null,
  source_title: null,
  source_meta: null,
  quote_or_summary: '리포트 조회가 12초 이상 지연됨',
  sentiment: 'negative',
  importance: 'high',
  created_by: ACTOR_ID,
  created_at: '2026-07-10T00:00:00.000Z',
};

const TASK_REQ_LINKS: ListEntityLinksResponse = {
  items: [
    {
      id: '81000000-0000-0000-0000-000000000081',
      source_type: 'finding',
      source_id: FINDING_ID,
      target_type: 'task_request',
      target_id: TASK_REQ_ID,
      relation_type: 'requested_task',
      visibility: 'internal_only',
      status: 'active',
      managed_system_id: SYSTEM_ID,
      visibility_state: 'allowed',
      created_by: ACTOR_ID,
      created_at: '2026-07-10T00:00:00.000Z',
      updated_at: null,
      target_summary: {
        type: 'task_request',
        id: TASK_REQ_ID,
        display_id: 'TREQ-401',
        source_type: 'finding',
        source_id: FINDING_ID,
        evidence_summary: '리포트 조회 지연 근거',
        requested_outcome: '인덱스 점검 요청',
        status: 'pending_review',
        primary_managed_system_id: SYSTEM_ID,
        requester_actor_id: ACTOR_ID,
      },
    },
  ],
  page: { has_more: false },
};

type ScriptedResponse = { status: number; body: unknown };

const ORIGINAL_FETCH = globalThis.fetch;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeSeam() {
  const title = vi.fn();
  const seam: HostSeam = {
    canLink: vi.fn(() => true),
    Link: ({ to, children, ...rest }: HostLinkProps) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
    notify: vi.fn(() => 'notice'),
    dismiss: vi.fn(),
    useNavigate: () => vi.fn(),
    useTitle: title,
  };
  return { seam, title };
}

function Harness(props: UseFindingDetailPartsArgs) {
  const parts = useFindingDetailParts(props);
  return (
    <div>
      <div data-testid="view">{parts.view.kind}</div>
      <div data-testid="title">{parts.title}</div>
      <div data-testid="body">{parts.body}</div>
    </div>
  );
}

describe('FindingDetailParts reread contract (#5016)', () => {
  let findingQueue: ScriptedResponse[] = [];
  let highlightsQueue: ScriptedResponse[] = [];
  let clusterQueue: ScriptedResponse[] = [];
  let taskLinksQueue: ScriptedResponse[] = [];
  let meRole: 'admin' | 'user' = 'user';
  let permissionState: 'approved' | 'denied' = 'approved';

  function installFetch(): void {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname;

      if (path === `/findings/${FINDING_ID}`) {
        const next = findingQueue.shift();
        if (next) return jsonResponse(next.status, next.body);
        return jsonResponse(200, FINDING_DTO);
      }
      if (path === `/findings/${FINDING_ID}/evidence-highlights`) {
        const next = highlightsQueue.shift();
        if (next) return jsonResponse(next.status, next.body);
        return jsonResponse(200, { items: [HIGHLIGHT_DTO] });
      }
      if (path === `/voc-clusters/${CLUSTER_ID}`) {
        const next = clusterQueue.shift();
        if (next) return jsonResponse(next.status, next.body);
        return jsonResponse(200, CLUSTER_DTO);
      }
      if (path === '/entity-links') {
        if (url.searchParams.get('source_type') === 'finding') {
          const next = taskLinksQueue.shift();
          if (next) return jsonResponse(next.status, next.body);
          return jsonResponse(200, TASK_REQ_LINKS);
        }
        return jsonResponse(200, { items: [], page: { has_more: false } });
      }
      if (path === '/me') {
        return jsonResponse(200, {
          workspace_id: WORKSPACE_ID,
          actor: {
            id: ACTOR_ID,
            external_id: 'ext-1',
            email: 'analyst@example.test',
            display_name: '분석가',
            role_level: meRole,
          },
        });
      }
      if (path === '/me/permissions/check') {
        return jsonResponse(200, {
          state: permissionState,
          decision: { allow: permissionState === 'approved' },
        });
      }
      if (path === `/findings/${FINDING_ID}/comments`) {
        return jsonResponse(200, { items: [], page: { has_more: false } });
      }
      if (path === '/actors') {
        return jsonResponse(200, {
          items: [{ id: ACTOR_ID, display_name: '분석가', status: 'active' }],
        });
      }
      if (path === '/managed-systems') {
        return jsonResponse(200, {
          items: [{ id: SYSTEM_ID, name: 'Billing Ops', archived_at: null }],
        });
      }
      return jsonResponse(200, { items: [] });
    }) as typeof globalThis.fetch;
  }

  beforeEach(() => {
    findingQueue = [];
    highlightsQueue = [];
    clusterQueue = [];
    taskLinksQueue = [];
    meRole = 'user';
    permissionState = 'approved';
    installFetch();
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  function renderFinding() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { seam, title } = makeSeam();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <Harness findingId={FINDING_ID} onClose={() => {}} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    return { client, title };
  }

  it('200 then 503 keeps content, document title, and typed text, shows exactly one RereadFailedNotice, and recovers on retry', async () => {
    const user = userEvent.setup();
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Temporary outage' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Retry attempt 1' } },
      { status: 200, body: { ...FINDING_DTO, summary: '갱신된 쿼리 플랜 요약' } },
    ];
    highlightsQueue = [
      { status: 200, body: { items: [HIGHLIGHT_DTO] } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Highlights down' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Highlights retry 1' } },
      { status: 200, body: { items: [HIGHLIGHT_DTO] } },
    ];
    clusterQueue = [
      { status: 200, body: CLUSTER_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Cluster down' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Cluster retry 1' } },
      { status: 200, body: CLUSTER_DTO },
    ];
    taskLinksQueue = [
      { status: 200, body: TASK_REQ_LINKS },
      { status: 503, body: { code: 'internal.unexpected', message: 'Task links down' } },
      { status: 200, body: TASK_REQ_LINKS },
    ];

    const { client, title } = renderFinding();

    // Wait for initial 200 content to render
    expect(await screen.findByText('쿼리 플랜 개선 필요')).toBeInTheDocument();
    expect(await screen.findByText('리포트 조회가 12초 이상 지연됨')).toBeInTheDocument();
    expect(await screen.findByText('결제 실패 클러스터')).toBeInTheDocument();
    expect(await screen.findByText('TREQ-401')).toBeInTheDocument();
    expect(title).toHaveBeenLastCalledWith('FIN-179 · 리포트 속도 저하');

    // Type draft text into the Progress Notes composer inside the Finding detail
    await waitFor(() =>
      expect(
        screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror'),
      ).not.toBeNull(),
    );
    const editorDom = screen
      .getByTestId('progress-notes-composer')
      .querySelector('.ProseMirror') as HTMLElement & {
      editor: { commands: { setContent: (v: string) => void }; getText: () => string };
    };
    act(() => {
      editorDom.editor.commands.setContent('인덱스 배포 일정 확인 중');
    });
    expect(editorDom.editor.getText()).toContain('인덱스 배포 일정 확인 중');

    // Trigger failed re-reads (503) across Finding detail and its drawn sub-queries
    await act(async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['finding', FINDING_ID] }),
        client.invalidateQueries({ queryKey: ['finding', FINDING_ID, 'evidence-highlights'] }),
        client.invalidateQueries({ queryKey: ['voc-cluster', CLUSTER_ID] }),
        client.invalidateQueries({ queryKey: ['entity-links', 'finding', FINDING_ID, 'requested_task'] }),
      ]);
    });

    // Exactly one RereadFailedNotice appears
    await waitFor(() => {
      const notices = screen.getAllByText(
        '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.',
      );
      expect(notices).toHaveLength(1);
    });
    expect(document.querySelectorAll('[data-voc-reread-notice]')).toHaveLength(1);

    // Content, sub-sections, document title, and typed text all stay intact
    expect(screen.getByTestId('view')).toHaveTextContent('full');
    expect(screen.getByText('쿼리 플랜 개선 필요')).toBeInTheDocument();
    expect(screen.getByText('리포트 조회가 12초 이상 지연됨')).toBeInTheDocument();
    expect(screen.getByText('결제 실패 클러스터')).toBeInTheDocument();
    expect(screen.getByText('TREQ-401')).toBeInTheDocument();
    expect(title).toHaveBeenLastCalledWith('FIN-179 · 리포트 속도 저하');
    expect(
      (
        screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror') as
          | (HTMLElement & { editor: { getText: () => string } })
          | null
      )?.editor.getText(),
    ).toContain('인덱스 배포 일정 확인 중');

    // Retry via the notice recovers all failed reads and clears the notice
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => {
      expect(screen.getByText('갱신된 쿼리 플랜 요약')).toBeInTheDocument();
    });
    expect(
      screen.queryByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
    ).toBeNull();
    expect(
      (
        screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror') as
          | (HTMLElement & { editor: { getText: () => string } })
          | null
      )?.editor.getText(),
    ).toContain('인덱스 배포 일정 확인 중');
  });

  it('action gates stay raw ("what is allowed stays the same")', async () => {
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Temporary outage' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Retry 1' } },
    ];

    const { client } = renderFinding();
    expect(await screen.findByText('쿼리 플랜 개선 필요')).toBeInTheDocument();

    // Initially approved -> action CTAs enabled
    await waitFor(() => {
      expect(screen.getByTestId('add-evidence-btn')).not.toBeDisabled();
    });
    expect(screen.getByTestId('link-evidence-btn')).not.toBeDisabled();
    expect(screen.getByTestId('mark-not-actionable-btn')).not.toBeDisabled();

    // Permission changes to denied while Finding detail also fails to re-read (503)
    permissionState = 'denied';
    await act(async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['permission-check'] }),
        client.invalidateQueries({ queryKey: ['finding', FINDING_ID] }),
      ]);
    });

    // Finding content stays visible with the notice, while action gates immediately close
    await waitFor(() => {
      expect(screen.getByTestId('add-evidence-btn')).toBeDisabled();
    });
    expect(screen.getByTestId('link-evidence-btn')).toBeDisabled();
    expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled();
    expect(screen.getByText('쿼리 플랜 개선 필요')).toBeInTheDocument();
    expect(
      screen.getAllByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
    ).toHaveLength(1);
  });

  it('409 then 503 withdraws cached Finding on 409 so a later 503 never restores it', async () => {
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 409, body: { code: 'conflict.state', message: 'Finding archived/refused' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Outage after refusal' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Retry 1' } },
    ];

    const { client } = renderFinding();
    expect(await screen.findByText('쿼리 플랜 개선 필요')).toBeInTheDocument();

    // 409 refusal withdraws data and closes the detail view
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['finding', FINDING_ID] });
    });
    await waitFor(() => {
      expect(screen.getByTestId('view')).toHaveTextContent('error');
    });
    expect(screen.queryByText('쿼리 플랜 개선 필요')).toBeNull();

    // Subsequent 503 cannot resurrect the withdrawn Finding
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['finding', FINDING_ID] });
    });
    await waitFor(() => {
      expect(screen.getByTestId('view')).toHaveTextContent('error');
    });
    expect(screen.queryByText('쿼리 플랜 개선 필요')).toBeNull();
  });
});
