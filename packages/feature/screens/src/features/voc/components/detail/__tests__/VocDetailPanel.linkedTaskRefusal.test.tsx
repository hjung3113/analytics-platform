import type { FindingDto, TaskDetailDto, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FullFindingDetail } from '../../../../findings/components/FindingDetail/FullFindingDetail';
import { shortId } from '../../../../../lib/identity';
import { shouldRetryQuery } from '../../../../../lib/query/query-client';
import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';
import { useVocDetailPanelController } from '../useVocDetailPanelController';
import { DETAIL_ENVELOPE, ME_RESPONSE } from './_fixtures';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode;
    to: string;
    className?: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useRouter: () => undefined,
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/vocs', searchStr: '?view=inbox', hash: '' } }),
}));

vi.mock('../../../../findings/hooks/useEvidenceHighlights', () => ({
  useEvidenceHighlights: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('../../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { role_level: 'admin' } } }),
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { role_level: 'admin' } } }),
}));

const TASK_ID = '20000000-0000-4000-8000-000000000033';

const TASK_DETAIL: TaskDetailDto = {
  id: TASK_ID,
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'TASK-933',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  title: '알림 발송 지연 수정',
  status: 'doing',
  priority: 'high',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '40000000-0000-4000-8000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

const VOC_WITH_LINKED_TASK: VocDetailEnvelope = {
  ...DETAIL_ENVELOPE,
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  links: [
    {
      id: '50000000-0000-0000-0000-000000000033',
      source_type: 'voc',
      source_id: DETAIL_ENVELOPE.id,
      target_type: 'task',
      target_id: TASK_ID,
      relation_type: 'related_to',
      visibility: 'internal_only',
      status: 'active',
      managed_system_id: '30000000-0000-4000-8000-000000000003',
      created_by: '40000000-0000-4000-8000-000000000004',
      created_at: '2026-07-10T00:00:00.000Z',
      updated_at: null,
      visibility_state: 'allowed',
    },
  ],
};

const FINDING: FindingDto = {
  id: '10000000-0000-0000-0000-000000000033',
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'FIN-193',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  title: '알림 큐 적체',
  summary: '재시도 간격 검토 필요',
  source_type: 'manual',
  source_id: null,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 0,
  severity: 'medium',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: TASK_ID,
  linked_milestone_id: null,
  created_by: '40000000-0000-4000-8000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

function VocLinkedTaskView({ voc }: { voc: VocDetailEnvelope }) {
  const controller = useVocDetailPanelController({
    voc,
    vocId: voc.id,
    managedSystemId: voc.primary_managed_system_id,
    canRenderAllowedTask: true,
    me: ME_RESPONSE,
  });
  return <div>{controller.linkedTask ? controller.linkedTask.title : '연결된 Task 없음'}</div>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VOC detail linked Task refusal shared cache', () => {
  it('withdraws the linked Task on VOC refusal so a later Finding 503 does not show the former title', async () => {
    let taskCalls = 0;
    let nextTaskResponse: () => Response = () =>
      new Response(JSON.stringify(TASK_DETAIL), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === `/tasks/${TASK_ID}`) {
          taskCalls += 1;
          return nextTaskResponse();
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    retireRefusedAnswers(queryClient);

    const vocMount = render(
      <QueryClientProvider client={queryClient}>
        <VocLinkedTaskView voc={VOC_WITH_LINKED_TASK} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('알림 발송 지연 수정')).toBeInTheDocument();
    expect(taskCalls).toBe(1);

    nextTaskResponse = () =>
      new Response(JSON.stringify({ code: 'permission.denied', message: 'refused' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', TASK_ID] });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(['task', TASK_ID])?.status).toBe('error'),
    );
    expect(screen.queryByText('알림 발송 지연 수정')).not.toBeInTheDocument();
    expect(screen.getByText('연결된 Task 없음')).toBeInTheDocument();

    vocMount.unmount();

    const callsBeforeFinding = taskCalls;
    nextTaskResponse = () =>
      new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });

    render(
      <QueryClientProvider client={queryClient}>
        <FullFindingDetail finding={FINDING} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(taskCalls).toBeGreaterThan(callsBeforeFinding));
    await waitFor(() =>
      expect(queryClient.getQueryState(['task', TASK_ID])?.fetchStatus).toBe('idle'),
    );
    expect(screen.queryByText('알림 발송 지연 수정')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-933')).not.toBeInTheDocument();
    expect(screen.getByText(shortId(TASK_ID))).toBeInTheDocument();
  });
});
