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
import { findingSourceVoc, linkedTask, vocEvidence } from '../../../../../test/fixtures/finding-detail';
import { useEditorTimerCleanup } from '../../../../../test/realEditor';
import { TaskListScreen } from '../../../../tasks/routes/TaskListScreen';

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

const outage = { status: 503, body: { code: 'internal.unexpected', message: 'Temporary outage' } };
const refusal = { status: 403, body: { code: 'permission.denied', message: 'Forbidden' } };
const rereadMessage = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';

const ORIGINAL_FETCH = globalThis.fetch;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function deferResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(finish => { resolve = finish; });
  return { promise, resolve };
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
  useEditorTimerCleanup();

  let findingQueue: ScriptedResponse[] = [];
  let highlightsQueue: ScriptedResponse[] = [];
  let clusterQueue: ScriptedResponse[] = [];
  let taskLinksQueue: ScriptedResponse[] = [];
  let commentsQueue: ScriptedResponse[] = [];
  let permissionQueue: ScriptedResponse[] = [];
  let candidatesQueue: ScriptedResponse[] = [];
  let taskQueue: ScriptedResponse[] = [];
  let evidenceLinks: ListEntityLinksResponse = { items: [], page: { has_more: false } };
  let listFinding = FINDING_DTO;
  let meRole: 'admin' | 'user' = 'user';
  let permissionState: 'approved' | 'denied' = 'approved';

  function installFetch(): void {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname;

      if (path === `/findings/${FINDING_ID}`) {
        if (init?.method === 'PATCH') return jsonResponse(200, FINDING_DTO);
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
        return jsonResponse(200, evidenceLinks);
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
        const next = permissionQueue.shift();
        if (next) return jsonResponse(next.status, next.body);
        return jsonResponse(200, {
          state: permissionState,
          decision: { allow: permissionState === 'approved' },
        });
      }
      if (path === `/findings/${FINDING_ID}/owner-candidates`) {
        const next = candidatesQueue.shift();
        return next
          ? jsonResponse(next.status, next.body)
          : jsonResponse(200, { actors: [] });
      }
      if (path === `/tasks/${linkedTask.id}`) {
        const next = taskQueue.shift();
        return next ? jsonResponse(next.status, next.body) : jsonResponse(200, linkedTask);
      }
      if (path === '/tasks') return jsonResponse(200, { items: [{ ...linkedTask, primary_managed_system_id: SYSTEM_ID }], page: { has_more: false } });
      if (path === `/vocs/${findingSourceVoc.id}`) return jsonResponse(200, findingSourceVoc);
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
    permissionQueue = [];
    candidatesQueue = [];
    taskQueue = [];
    evidenceLinks = { items: [], page: { has_more: false } };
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
    return { ...view, client, title, seam };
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

  it.each([403, 404])('withdraws the Cluster on %s while the Finding is unconfirmed', async (status) => {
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
    const sourceHref = `/voc-clusters/${CLUSTER_ID}`;
    expect(screen.getByRole('link', { name: /CLU-9001/ })).toHaveAttribute('href', sourceHref);
    clusterQueue = [{ ...refusal, status }];
    findingQueue = [outage, outage];

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-cluster', CLUSTER_ID], refetchType: 'none' });
      client.getQueryCache().onFocus();
    });
    await waitFor(() => expect(screen.queryByText(CLUSTER_DTO.title)).not.toBeInTheDocument());
    expect(document.querySelector(`a[href="${sourceHref}"]`)).toBeNull();
  });

  it('closes writes during a permission outage, preserving the owner editor and typed note until retry', async () => {
    const { client } = renderFinding();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
    const owner = screen.getByRole('combobox', { name: '담당자' });
    const save = screen.getByRole('button', { name: '저장' });
    const { composer, submit } = await typeNote();
    expect(save).toBeEnabled();
    expect(submit).toBeEnabled();
    permissionQueue = [outage];
    await act(async () => { await client.invalidateQueries({ queryKey: ['permission-check'] }); });
    await waitFor(() => expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled());

    for (const id of ['mark-not-actionable-btn', 'link-task-btn', 'request-task-btn', 'add-evidence-btn', 'link-evidence-btn']) {
      expect(screen.getByTestId(id)).toBeDisabled();
    }
    expect(save).toBeDisabled();
    expect(submit).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '담당자' })).toBe(owner);
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
    expect(screen.getAllByText(rereadMessage)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(submit).toBeEnabled();
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
  });

  async function typeNote() {
    const composer = await screen.findByTestId('progress-notes-composer');
    const editorDom = await screen.findByRole('textbox', { name: '진행 메모 내용' }) as HTMLElement & {
      editor: { commands: { setContent: (value: string) => void } };
    };
    act(() => { editorDom.editor.commands.setContent('다음 주에 다시 확인'); });
    return { composer, submit: screen.getByRole('button', { name: '메모 추가' }) };
  }

  it('keeps open drafts when only manage permission is denied', async () => {
    const { client } = renderFinding();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
    const owner = screen.getByRole('combobox', { name: '담당자' });
    const save = screen.getByRole('button', { name: '저장' });
    const { composer, submit } = await typeNote();

    permissionState = 'denied';
    await act(async () => { await client.invalidateQueries({ queryKey: ['permission-check'] }); });
    await waitFor(() => expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled());
    expect(composer).toBeInTheDocument();
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
    expect(screen.getByRole('combobox', { name: '담당자' })).toBe(owner);
    expect(submit).toBeDisabled();
    expect(save).toBeDisabled();

    permissionState = 'approved';
    await act(async () => { await client.invalidateQueries({ queryKey: ['permission-check'] }); });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(save).toBeEnabled();
    expect(composer).toHaveTextContent('다음 주에 다시 확인');
  });

  it('requires the selected Task in the latest successful candidate answer', async () => {
    const { client } = renderFinding();
    const user = userEvent.setup();
    const open = await screen.findByTestId('link-task-btn');
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    const select = await screen.findByRole('combobox', { name: 'Task' });
    select.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('option', { name: new RegExp(linkedTask.display_id) });
    await user.keyboard('{Enter}');
    const submit = screen.getByTestId('link-task-submit');
    expect(submit).toBeEnabled();

    const fetch = globalThis.fetch;
    vi.mocked(fetch).mockImplementationOnce(async () => jsonResponse(outage.status, outage.body));
    const refresh = () => client.invalidateQueries({ queryKey: ['tasks', 'finding-link-picker', SYSTEM_ID] });
    await act(refresh);
    await screen.findByText('Task 목록을 불러오지 못했습니다.');
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(submit).toBeEnabled());
    vi.mocked(fetch).mockImplementationOnce(async () => jsonResponse(200, { items: [], page: { has_more: false } }));
    await act(refresh);
    await screen.findByText('연결 가능한 같은 시스템 Task가 없습니다.');
    expect(submit).toBeDisabled();
  });

  it.each(['status', 'owner'] as const)('does not publish a late %s write after a Finding refusal', async (surface) => {
    const fetch = globalThis.fetch;
    const read = vi.mocked(fetch).getMockImplementation();
    if (!read) throw new Error('Expected the scripted read transport');
    const write = deferResponse();
    vi.mocked(fetch).mockImplementation((input, init) => init?.method === 'PATCH' ? write.promise : read(input, init));
    const { client } = renderFinding(new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } }));
    const user = userEvent.setup();
    await screen.findByRole('link', { name: /CLU-9001/ });
    if (surface === 'owner') await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
    const save = surface === 'owner' ? screen.getByRole('button', { name: '저장' }) : screen.getByTestId('mark-not-actionable-btn');
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));

    const key = ['finding', FINDING_ID];
    findingQueue = [refusal, outage, outage];
    await act(async () => { await client.invalidateQueries({ queryKey: key, exact: true }); });
    await waitFor(() => expect(screen.queryByText(FINDING_DTO.summary)).not.toBeInTheDocument());
    const republished = vi.fn();
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type === 'updated' && client.getQueryData(key)) republished();
    });
    try {
      await act(async () => { write.resolve(jsonResponse(200, FINDING_DTO)); });
      await waitFor(() => expect(client.isMutating()).toBe(0));
      await waitFor(() => expect(client.isFetching({ queryKey: key, exact: true })).toBe(0));
      expect(republished).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: /CLU-9001|TREQ-401/ })).not.toBeInTheDocument();
    } finally {
      unsubscribe();
    }
  });

  it('ends each of two owner saves at the write answer while the record is still being read', async () => {
    const { client, seam } = renderFinding();
    const user = userEvent.setup();
    await screen.findByRole('button', { name: '담당자 변경' });
    const request = vi.mocked(fetch);
    const read = request.getMockImplementation();
    if (!read) throw new Error('Expected the scripted read transport');
    const keys: (string | null)[] = [];
    let refresh = deferResponse();
    request.mockImplementation((input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path !== `/findings/${FINDING_ID}`) return read(input, init);
      if (init?.method !== 'PATCH') return refresh.promise;
      keys.push(new Headers(init.headers).get('Idempotency-Key'));
      return Promise.resolve(jsonResponse(200, { ...FINDING_DTO, summary: 'PATCH only' }));
    });

    for (const summary of ['첫 번째 조회 결과', '두 번째 조회 결과']) {
      const edit = screen.getByRole('button', { name: '담당자 변경' });
      await user.click(edit);
      await user.click(screen.getByRole('button', { name: '저장' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument());
      expect(client.isMutating()).toBe(0);
      const busyEdit = screen.getByRole('button', { name: '담당자 변경' });
      expect(busyEdit).toHaveAttribute('aria-disabled', 'true');
      expect(busyEdit).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled();
      expect(screen.queryByText('PATCH only')).not.toBeInTheDocument();
      await act(async () => refresh.resolve(jsonResponse(200, { ...FINDING_DTO, summary })));
      expect(await screen.findByText(summary)).toBeInTheDocument();
      expect(busyEdit).toHaveAttribute('aria-disabled', 'false');
      refresh = deferResponse();
    }
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    expect(seam.notifyError).not.toHaveBeenCalled();
  });

  it('offers Undo for the original Finding after its drawer closes during the write', async () => {
    const { unmount, seam } = renderFinding();
    const request = vi.mocked(fetch);
    const read = request.getMockImplementation();
    if (!read) throw new Error('Expected the scripted read transport');
    const write = deferResponse();
    const patches: { path: string; status: string; key: string | null }[] = [];
    request.mockImplementation((input, init) => {
      if (init?.method !== 'PATCH') return read(input, init);
      patches.push({
        path: new URL(String(input), 'http://localhost').pathname,
        status: JSON.parse(String(init.body)).status,
        key: new Headers(init.headers).get('Idempotency-Key'),
      });
      return patches.length === 1 ? write.promise : Promise.resolve(jsonResponse(200, FINDING_DTO));
    });
    const mark = await screen.findByTestId('mark-not-actionable-btn');
    await waitFor(() => expect(mark).toBeEnabled());
    await userEvent.click(mark);
    await waitFor(() => expect(patches).toHaveLength(1));
    unmount();
    await act(async () => write.resolve(jsonResponse(200, { ...FINDING_DTO, status: 'not_actionable' })));

    const receipt = seam.notify && vi.mocked(seam.notify).mock.lastCall?.[0];
    expect(receipt).toMatchObject({ variant: 'undo', message: '조치 불필요로 표시했습니다.' });
    await act(async () => { receipt?.action?.onAction(); });
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalledWith('Finding 상태를 되돌렸습니다.'));
    expect(patches.map(({ path, status }) => ({ path, status }))).toEqual([
      { path: `/findings/${FINDING_ID}`, status: 'not_actionable' },
      { path: `/findings/${FINDING_ID}`, status: 'active' },
    ]);
    expect(patches[1]?.key).not.toBe(patches[0]?.key);
  });

  it('announces the owner save at its write answer and shows a later read failure in the drawer', async () => {
    const { client, seam } = renderFinding(new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
    const save = screen.getByRole('button', { name: '저장' });
    const fetch = vi.mocked(globalThis.fetch);
    const read = fetch.getMockImplementation();
    if (!read) throw new Error('Expected the scripted read transport');
    const refresh = deferResponse();
    const refreshStarted = vi.fn();
    fetch.mockImplementation((input, init) => {
      if (new URL(String(input), 'http://localhost').pathname === `/findings/${FINDING_ID}` && init?.method !== 'PATCH') {
        refreshStarted();
        return refresh.promise.then(response => response.clone());
      }
      return read(input, init);
    });
    await user.click(save);
    await waitFor(() => expect(refreshStarted).toHaveBeenCalled());
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalledWith('담당자를 저장했습니다.'));
    await waitFor(() => expect(save).not.toBeInTheDocument());
    expect(client.isMutating()).toBe(0);
    await act(async () => { refresh.resolve(jsonResponse(outage.status, outage.body)); });
    expect(await screen.findByText(rereadMessage)).toBeInTheDocument();
    expect(seam.notifyError).not.toHaveBeenCalled();
    expect(save).not.toBeInTheDocument();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });

  async function failFinding(client: QueryClient) {
    findingQueue = [outage, outage];
    await act(async () => { await client.invalidateQueries({ queryKey: ['finding', FINDING_ID], exact: true }); });
    await screen.findByText(rereadMessage);
  }

  it.each(['owner and note', 'Task link', 'Task Request'] as const)('closes an open %s write when the Finding re-read fails', async (surface) => {
    const { client } = renderFinding();
    const user = userEvent.setup();
    let submits: HTMLElement[];
    if (surface === 'owner and note') {
      await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
      submits = [screen.getByRole('button', { name: '저장' }), (await typeNote()).submit];
    } else if (surface === 'Task link') {
      const open = await screen.findByTestId('link-task-btn');
      await waitFor(() => expect(open).toBeEnabled());
      await user.click(open);
      const select = await screen.findByRole('combobox', { name: 'Task' });
      select.focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('option', { name: new RegExp(linkedTask.display_id) })).toBeInTheDocument();
      await user.keyboard('{Enter}');
      submits = [screen.getByTestId('link-task-submit')];
    } else {
      const open = await screen.findByTestId('request-task-btn');
      await waitFor(() => expect(open).toBeEnabled());
      await user.click(open);
      await user.type(screen.getByRole('textbox', { name: /요청 결과/ }), '조회 지연 원인 확인');
      submits = [screen.getByTestId('request-task-submit')];
    }
    for (const submit of submits) expect(submit).toBeEnabled();
    await failFinding(client);
    for (const submit of submits) {
      expect(submit).toBeInTheDocument();
      expect(submit).toBeDisabled();
    }
  });

  it('retries owner candidates during a Finding outage and reopens save after recovery', async () => {
    const { client } = renderFinding();
    const user = userEvent.setup();
    candidatesQueue = [outage];
    await user.click(await screen.findByRole('button', { name: '담당자 변경' }));
    await screen.findByText('담당자 후보를 불러오지 못했습니다.');
    const candidateRetry = screen.getByRole('button', { name: '다시 시도' });
    await failFinding(client);
    const save = screen.getByRole('button', { name: '저장' });
    await user.click(candidateRetry);
    await screen.findByText('지정할 수 있는 담당자가 없습니다.');
    expect(save).toBeDisabled();
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([input]) =>
      new URL(String(input), 'http://localhost').pathname.endsWith('/owner-candidates'))).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(save).not.toBeInTheDocument());
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([input, init]) =>
      new URL(String(input), 'http://localhost').pathname === `/findings/${FINDING_ID}` &&
      init?.method === 'PATCH')).toBe(true);
  });

  it('drops the retained Finding and its dependent reads after refusal', async () => {
    const { client } = renderFinding();
    await screen.findByRole('link', { name: /CLU-9001/ });
    await failFinding(client);
    findingQueue = [refusal, refusal];
    await act(async () => { await client.invalidateQueries({ queryKey: ['finding', FINDING_ID], exact: true }); });
    await waitFor(() => expect(screen.queryByText(FINDING_DTO.summary)).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: /CLU-9001|TREQ-401/ })).not.toBeInTheDocument();
    vi.mocked(globalThis.fetch).mockClear();
    await act(async () => {
      await client.invalidateQueries({ refetchType: 'none' });
      client.getQueryCache().onFocus();
    });
    const paths = vi.mocked(globalThis.fetch).mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
    expect(paths.every((path) => path === `/findings/${FINDING_ID}`)).toBe(true);
  });

  it('keeps navigable links after the Finding, requested links and highlights fail', async () => {
    findingQueue = [{ status: 200, body: { ...FINDING_DTO, linked_task_id: linkedTask.id } }];
    highlightsQueue = [{ status: 200, body: { items: [
      { ...vocEvidence, finding_id: FINDING_ID, source_id: findingSourceVoc.id },
    ] } }];
    evidenceLinks = {
      ...TASK_REQ_LINKS,
      items: [{
        id: '82000000-0000-0000-0000-000000000082',
        source_type: 'voc',
        source_id: findingSourceVoc.id,
        target_type: 'finding',
        target_id: FINDING_ID,
        relation_type: 'evidence_of',
        visibility: 'internal_only',
        visibility_state: 'allowed',
        status: 'active',
        managed_system_id: SYSTEM_ID,
        created_by: ACTOR_ID,
        created_at: '2026-07-10T00:00:00.000Z',
        updated_at: null,
      }],
    };
    const { client } = renderFinding();
    await screen.findByRole('link', { name: new RegExp(findingSourceVoc.title) });
    await screen.findByRole('link', { name: /TASK-3301/ });
    await screen.findByRole('link', { name: /CLU-9001/ });
    await screen.findByTestId('evidence-source-id');
    await screen.findByRole('link', { name: /TREQ-401/ });
    highlightsQueue = [outage];
    taskLinksQueue = [outage];
    await failFinding(client);
    await act(async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['entity-links', 'finding', FINDING_ID, 'requested_task'] }),
        client.invalidateQueries({ queryKey: ['finding', FINDING_ID, 'evidence-highlights'] }),
      ]);
    });
    expect(screen.getByRole('link', { name: /TREQ-401/ })).toHaveAttribute('href', `/tasks?view=requests&param=${TASK_REQ_ID}`);
    expect(screen.getByRole('link', { name: /TASK-3301/ })).toHaveAttribute('href', `/tasks?view=backlog&param=${linkedTask.id}`);
    expect(screen.getByRole('link', { name: /CLU-9001/ })).toHaveAttribute('href', `/voc-clusters/${CLUSTER_ID}`);
    expect(screen.getByRole('link', { name: new RegExp(findingSourceVoc.title) })).toHaveAttribute(
      'href', `/vocs?view=inbox&selected=${findingSourceVoc.id}`,
    );
    expect(screen.getByTestId('evidence-source-id')).toHaveAttribute('href', `/vocs?view=inbox&selected=${findingSourceVoc.id}`);
  });

  it.each(['list', 'Finding'] as const)('retries a transient Task read with the %s observer mounted last', async (last) => {
    const client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } });
    const { seam } = makeSeam();
    seam.useSearch = () => ({ param: linkedTask.id });
    findingQueue = [{ status: 200, body: { ...FINDING_DTO, linked_task_id: linkedTask.id } }];
    const scene = (both: boolean) => (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          {(both || last === 'Finding') && <TaskListScreen view="backlog" autoSelect={false} renderDetail={() => null} />}
          {(both || last === 'list') && <Harness findingId={FINDING_ID} onClose={() => {}} />}
        </HostSeamProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(scene(false));
    const queryKey = ['task', linkedTask.id];
    await waitFor(() => expect(client.getQueryData(queryKey)).toMatchObject({ id: linkedTask.id }));
    rerender(scene(true));
    await screen.findByRole('link', { name: /TASK-3301/ });
    const refreshed = { ...linkedTask, title: 'Updated Task title' };
    taskQueue = [outage, { status: 200, body: refreshed }];
    await act(async () => { await client.refetchQueries({ queryKey, exact: true }); });
    expect(await screen.findByRole('link', { name: /Updated Task title/ })).toBeInTheDocument();
    expect(taskQueue).toHaveLength(0);
  });

  it.each(['Finding', 'Cluster'] as const)('rejects a wrong %s identity on first read and re-read', async (record) => {
    const wrongId = 'aa000000-0000-4000-8000-000000000001';
    const isFinding = record === 'Finding';
    const right = isFinding ? FINDING_DTO : CLUSTER_DTO;
    const wrong = { ...right, id: wrongId, title: 'Wrong record title' };
    const responses = [{ status: 200, body: wrong }, { status: 200, body: right }, { status: 200, body: wrong }];
    if (isFinding) findingQueue = responses;
    else clusterQueue = responses;
    const key = [isFinding ? 'finding' : 'voc-cluster', right.id];
    const { client } = renderFinding();
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('error'));
    expect(client.getQueryData(key)).toBeUndefined();
    expect(screen.queryByText(wrong.title)).not.toBeInTheDocument();
    await act(async () => { await client.invalidateQueries({ queryKey: key, exact: true }); });
    expect((await screen.findAllByText(right.title)).length).toBeGreaterThan(0);
    await act(async () => { await client.invalidateQueries({ queryKey: key, exact: true }); });
    expect(await screen.findByText(rereadMessage)).toBeInTheDocument();
    expect(screen.queryByText(wrong.title)).not.toBeInTheDocument();
    expect(client.getQueryData(key)).toMatchObject({ id: right.id });
    if (isFinding) expect(screen.getByTestId('mark-not-actionable-btn')).toBeDisabled();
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
