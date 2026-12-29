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
import { type FindingDetailPartsProps, FindingDetail } from '../FindingDetailParts';
import { FindingsScreen } from '../../../routes/FindingsScreen';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';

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

function Harness(props: Omit<FindingDetailPartsProps, 'children'>) {
  return (
    <FindingDetail {...props}>
      {(parts) => (
        <div>
          <div data-testid="view">{parts.view.kind}</div>
          <div data-testid="title">{parts.title}</div>
          <div data-testid="body">{parts.body}</div>
        </div>
      )}
    </FindingDetail>
  );
}

describe('FindingDetailParts reread contract (#5016)', () => {
  let findingQueue: ScriptedResponse[] = [];
  let highlightsQueue: ScriptedResponse[] = [];
  let clusterQueue: ScriptedResponse[] = [];
  let taskLinksQueue: ScriptedResponse[] = [];
  let commentsQueue: ScriptedResponse[] = [];
  let listFinding = FINDING_DTO;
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
        const next = commentsQueue.shift();
        if (next) return jsonResponse(next.status, next.body);
        return jsonResponse(200, { items: [], page: { has_more: false } });
      }
      if (path === '/findings') {
        return jsonResponse(200, { items: [listFinding], page: { total: 1, has_more: false } });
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
    commentsQueue = [];
    listFinding = FINDING_DTO;
    meRole = 'user';
    permissionState = 'approved';
    installFetch();
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  function renderFinding(
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    }),
    listMode?: 'unfiltered' | 'without execution',
  ) {
    const { seam, title } = makeSeam();
    if (listMode) seam.useSearch = () => ({
      selected: FINDING_ID,
      ...(listMode === 'without execution' ? { execution: 'none' } : {}),
    });
    const drawer = <Harness findingId={FINDING_ID} onClose={() => {}} />;
    const view = render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          {listMode ? <FindingsScreen renderDetail={() => drawer} renderDetailInPlace /> : drawer}
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    return { ...view, client, title };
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

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryDefaults(['finding', FINDING_ID, 'evidence-highlights'], { retry: 1 });
    client.setQueryDefaults(['voc-cluster', CLUSTER_ID], { retry: 1 });
    const { title } = renderFinding(client);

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

  it.each([false, true])('keeps the row and closes execution actions after a failed link read (pending: %s)', async (pending) => {
    const links = pending ? TASK_REQ_LINKS : { ...TASK_REQ_LINKS, items: [] };
    taskLinksQueue = [
      { status: 200, body: links },
      { status: 503, body: { code: 'internal.unexpected', message: 'Task links down' } },
    ];
    const { client } = renderFinding();
    await waitFor(() => expect(screen.getByTestId('request-task-btn')).toBeEnabled());
    if (pending) expect(screen.getByRole('link', { name: 'Task 요청 보기' })).toBeInTheDocument();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['entity-links', 'finding', FINDING_ID, 'requested_task'] });
    });

    expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('request-task-btn')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Task 요청 보기' })).not.toBeInTheDocument();
    expect(screen.getByTestId('add-evidence-btn')).toBeEnabled();
    if (pending) expect(screen.getByText('TREQ-401')).toBeInTheDocument();
  });

  it('closes record actions for an approved manager when only the Finding read fails', async () => {
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
    ];
    const { client } = renderFinding();
    await waitFor(() => expect(screen.getByTestId('mark-not-actionable-btn')).toBeEnabled());
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['finding', FINDING_ID], exact: true });
    });

    expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();
    expect(screen.getByText(FINDING_DTO.summary)).toBeInTheDocument();
    expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled();
    expect(screen.getByTestId('add-evidence-btn')).toBeDisabled();
    expect(screen.queryByRole('group', { name: '주요 실행' })).not.toBeInTheDocument();
  });

  it('keeps a known Cluster label without refreshing the link while the Finding is unconfirmed', async () => {
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    renderFinding(client);
    expect(await screen.findByText(CLUSTER_DTO.title)).toBeInTheDocument();
    await act(async () => { await client.invalidateQueries({ queryKey: ['finding', FINDING_ID], exact: true }); });
    expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-cluster', CLUSTER_ID], refetchType: 'none' });
      client.getQueryCache().onFocus();
    });
    const fetches = vi.mocked(globalThis.fetch).mock.calls.filter(([input]) =>
      new URL(String(input), 'http://localhost').pathname === `/voc-clusters/${CLUSTER_ID}`);
    expect(fetches).toHaveLength(1);
    expect(screen.getByText(CLUSTER_DTO.title)).toBeInTheDocument();
  });

  it('keeps an open Task Request draft and disables its submission while links are unconfirmed', async () => {
    taskLinksQueue = [
      { status: 200, body: { ...TASK_REQ_LINKS, items: [] } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Task links down' } },
    ];
    const { client } = renderFinding();
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('request-task-btn')).toBeEnabled());
    await user.click(screen.getByTestId('request-task-btn'));
    const outcome = screen.getByRole('textbox', { name: /요청 결과/ });
    await user.type(outcome, '조회 지연 원인 확인');
    const submit = screen.getByTestId('request-task-submit');
    expect(submit).toBeEnabled();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['entity-links', 'finding', FINDING_ID, 'requested_task'] });
    });
    expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();
    expect(outcome).toHaveValue('조회 지연 원인 확인');
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(outcome).toHaveValue('조회 지연 원인 확인');
  });

  it.each([
    ['add-evidence-btn', 'add-evidence-submit'],
    ['link-evidence-btn', 'link-evidence-submit'],
  ])('keeps the open %s form mounted and blocks its submission after a Finding outage', async (openId, submitId) => {
    findingQueue = [
      { status: 200, body: FINDING_DTO },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Finding down' } },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    renderFinding(client);
    await waitFor(() => expect(screen.getByTestId(openId)).toBeEnabled());
    await userEvent.click(screen.getByTestId(openId));
    const submit = await screen.findByTestId(submitId);
    expect(submit).toBeEnabled();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['finding', FINDING_ID], exact: true });
    });
    await waitFor(() => expect(submit).toBeDisabled());
    expect(screen.getByTestId(submitId)).toBe(submit);
  });

  it('keeps a typed note mounted during a comments outage and resumes submit after retry', async () => {
    commentsQueue = [
      { status: 200, body: { items: [], page: { has_more: false } } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Comments down' } },
    ];
    const { client } = renderFinding();
    const composer = await screen.findByTestId('progress-notes-composer');
    const editorDom = composer.querySelector('.ProseMirror') as HTMLElement & {
      editor: { commands: { setContent: (value: string) => void } };
    };
    act(() => { editorDom.editor.commands.setContent('다음 주에 다시 확인'); });
    const submit = screen.getByRole('button', { name: '메모 추가' });
    expect(submit).toBeEnabled();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['progress-notes', 'finding', FINDING_ID] });
    });
    expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();
    expect(screen.getByTestId('progress-notes-composer')).toBe(composer);
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
    expect(submit).toBeDisabled();
    expect(screen.getAllByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
  });

  it('withdraws the Finding notes answer on refusal so an outage cannot show it again', async () => {
    commentsQueue = [
      { status: 200, body: { items: [], page: { has_more: false } } },
      { status: 403, body: { code: 'permission.denied', message: 'Notes denied' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Comments down' } },
    ];
    const { client } = renderFinding();
    const key = ['progress-notes', 'finding', FINDING_ID];
    expect(await screen.findByText('아직 진행 메모가 없습니다.')).toBeInTheDocument();
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(client.getQueryData(key)).toBeUndefined();
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(await screen.findByText('진행 메모를 불러올 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('아직 진행 메모가 없습니다.')).not.toBeInTheDocument();
  });

  it('lets the reader retry an older notes page without a record refresh notice', async () => {
    commentsQueue = [
      { status: 200, body: { items: [], page: { has_more: true, cursor: 'older' } } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Older page down' } },
    ];
    renderFinding();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '이전 항목 더보기' }));
    expect(await screen.findByText('이전 항목을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect(retry).toBeEnabled();
    await user.click(retry);
    await waitFor(() => expect(screen.queryByText('이전 항목을 불러오지 못했습니다.')).not.toBeInTheDocument());
  });

  it.each(['highlights', 'cluster'] as const)('reopening after a %s refusal does not restore withdrawn content', async (surface) => {
    const isCluster = surface === 'cluster';
    const key = isCluster ? ['voc-cluster', CLUSTER_ID] : ['finding', FINDING_ID, 'evidence-highlights'];
    const title = isCluster ? CLUSTER_DTO.title : HIGHLIGHT_DTO.quote_or_summary ?? '';
    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 60_000 },
    });
    const first = renderFinding(client);
    expect(await screen.findByText(title)).toBeInTheDocument();
    const queue = isCluster ? clusterQueue : highlightsQueue;
    queue.push(
      { status: 403, body: { code: 'permission.denied', message: 'Read denied' } },
      { status: 503, body: { code: 'internal.unexpected', message: 'Temporary outage' } },
    );

    act(() => { void client.invalidateQueries({ queryKey: key }); });
    await waitFor(() => expect(client.getQueryState(key)?.fetchFailureCount).toBe(1));
    first.unmount();
    expect(client.getQueryData(key)).toBeUndefined();

    renderFinding(client);
    await waitFor(() => expect(queue).toHaveLength(0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  it.each(['unfiltered', 'without execution'] as const)('withdraws a refused Task Request with the %s list and drawer mounted', async (mode) => {
    const key = ['entity-links', 'finding', FINDING_ID, 'requested_task'];
    const client = createFeatureQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });
    if (mode === 'without execution') {
      listFinding = { ...FINDING_DTO, id: '10000000-0000-4000-8000-000000000002' };
    }
    renderFinding(client, mode);
    expect(await screen.findByText('TREQ-401')).toBeInTheDocument();
    const sharedQuery = client.getQueryCache().find({ queryKey: key });
    expect(sharedQuery?.getObserversCount()).toBe(2);
    taskLinksQueue.push(
      { status: 403, body: { code: 'permission.denied', message: 'Read denied' } },
      ...Array.from({ length: 4 }, () => ({
        status: 503, body: { code: 'internal.unexpected', message: 'Temporary outage' },
      })),
    );
    let refusalRead: Promise<void> | undefined;
    // Invalidate immediately after the list sets the shared options, before
    // the drawer can replace them. The drawer observer alone has a select.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'observerOptionsUpdated' || event.query !== sharedQuery || event.observer.options.select) return;
      unsubscribe();
      refusalRead = client.invalidateQueries({ queryKey: key });
    });
    try {
      listFinding = { ...listFinding, title: '갱신된 목록 항목' };
      await act(async () => { await client.invalidateQueries({ queryKey: ['findings'] }); });
      await waitFor(() => expect(refusalRead).toBeDefined());
      await act(async () => { await refusalRead; });
    } finally {
      unsubscribe();
    }
    expect(client.getQueryData(key)).toBeUndefined();
    await act(async () => {
      await client.invalidateQueries({ queryKey: key });
    });
    await waitFor(() => expect(screen.queryByText('TREQ-401')).not.toBeInTheDocument());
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
