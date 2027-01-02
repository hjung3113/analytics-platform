import { readResult } from '../../../../lib/query/use-read';
import { resolveActors } from '../../../../lib/api';
import * as barrel from '../../../../lib/api';
import { fetchManagedSystems } from '../../../../lib/api/managed-systems';
import { listMilestones } from '../../../../lib/api/milestones';
import { ApiError } from '../../../../lib/api/types';
import { useMe } from '../../../../lib/auth/useMe';
import { TASK_PRIORITY_LABELS } from '../../../../lib/copy/enum-labels';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import { managedSystemsCatalogQuery } from '../../../../lib/cross-system/useManagedSystemNames';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { taskRequestPage } from '../../../../test/task-request-pages';
import type { ListTaskRequestsQuery } from '@ap/feature-shared';
import {
  type MilestoneDto,
  convertTaskRequestRequestSchema,
  taskPrioritySchema,
} from '@ap/feature-shared';
import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { Profiler, useLayoutEffect, useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

async function chooseOption(label: string, optionName: string): Promise<void> {
  fireEvent.click(await screen.findByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

async function readOptions(label: string): Promise<HTMLElement[]> {
  fireEvent.click(await screen.findByRole('combobox', { name: label }));
  return screen.findAllByRole('option');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const api = vi.hoisted(() => ({
  apiClient: vi.fn(),
  convertTaskRequest: vi.fn(),
  fetchAnalyticsAreas: vi.fn(),
  useFindingDetail: vi.fn(),
  // Workspace directory fixtures, also used by scoped responses unless overridden.
  workspaceActors: [] as Array<{
    id: string;
    display_name: string;
    email: string;
    role_level: 'admin' | 'developer' | 'user';
    actor_type: 'internal_member' | 'system';
  }>,
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
const requestedOutcome225 = `핵심 결과 ${'x'.repeat(219)}`;
const requestedOutcome69 = `업무 결과 ${'x'.repeat(63)}`;
const truncationMarker = '…';
const taskTitleMaxLength = convertTaskRequestRequestSchema.shape.title.maxLength;

if (taskTitleMaxLength === null) {
  throw new Error('Task conversion title requires a canonical maximum length.');
}

const overLimitTitle = 'x'.repeat(taskTitleMaxLength + 1);
const taskRequest = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-42',
  source_type: 'finding' as const,
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: '쿼리 플랜 개선 필요',
  requested_outcome: requestedOutcome225,
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'approved' as const,
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};
const otherTaskRequest = {
  ...taskRequest,
  id: '10000000-0000-0000-0000-000000000002',
  display_id: 'REQ-43',
  requested_outcome: 'Review the second candidate task',
};

const milestoneOtherSystemId = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c2';
const milestoneBase = {
  workspace_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  analytics_area_id: null,
  why: 'Milestone for conversion picker tests',
  status: 'in_progress',
  owner_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',
  start_date: '2026-07-01',
  target_date: '2026-09-30',
  created_by: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',
  created_at: '2026-07-01T00:00:00.000Z',
  updated_at: '2026-07-01T00:00:00.000Z',
  progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
};
const milestoneForRequestSystem: MilestoneDto = {
  ...milestoneBase,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb3001',
  primary_managed_system_id: taskRequest.primary_managed_system_id,
  display_id: 'MLS-3001',
  title: 'Billing Q3 cutoff',
};
const milestoneForOtherSystem: MilestoneDto = {
  ...milestoneBase,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb3002',
  primary_managed_system_id: milestoneOtherSystemId,
  display_id: 'MLS-3002',
  title: 'Other system milestone',
};
const MILESTONES: MilestoneDto[] = [milestoneForRequestSystem, milestoneForOtherSystem];

const slot = vi.hoisted(() => {
  let node: unknown;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => node,
    set: (next: unknown) => {
      node = next;
      for (const listener of listeners) listener();
    },
  };
});
function SlotContent() {
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get) as import('react').ReactNode;
}

vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  return {
    ...actual,
    ListShell: ({
      notice,
      list,
      detailPanel,
    }: {
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div>
        <main>{notice}{list}</main>
        <aside>
          {detailPanel}
          <SlotContent />
        </aside>
      </div>
    ),
  };
});
vi.mock('../../../../ui/index', async () => {
  const actual = await vi.importActual<typeof import('../../../../ui/index')>('../../../../ui/index');
  return {
    ...actual,
    useDetailPanelSlot: (node: import('react').ReactNode) => {
      useLayoutEffect(() => {
        slot.set(node);
        return () => slot.set(undefined);
      }, [node]);
    },
  };
});
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
}));

vi.mock('../../../findings/public', () => ({
  useFindingDetail: (...args: unknown[]) => readResult(api.useFindingDetail(...args)),
}));
vi.mock('../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: (...args: unknown[]) => readResult(api.useFindingDetail(...args)),
}));
vi.mock('../../../../lib/api/milestones', () => ({
  listMilestones: vi.fn(),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: api.fetchAnalyticsAreas,
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: taskRequest.primary_managed_system_id, name: 'Billing Ops' }],
  })),
}));
// The reviewer filter still reads the workspace directory.
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: api.workspaceActors }),
}));
vi.mock('../../../../lib/api', () => ({
  apiClient: api.apiClient,
  approveTaskRequest: vi.fn(),
  convertTaskRequest: api.convertTaskRequest,
  fetchMe: vi.fn(async () => ({
    actor: { id: '60000000-0000-0000-0000-000000000006', role_level: 'admin' },
  })),
  fetchPermissionCheck: vi.fn(async () => ({ state: 'approved' })),
  fetchTaskRequests: vi.fn(async (options: ListTaskRequestsQuery) =>
    taskRequestPage([taskRequest], options),
  ),
  getTaskRequest: vi.fn(async () => taskRequest),
  linkExistingTask: vi.fn(),
  listTasks: vi.fn(async () => ({ items: [] })),
  rejectTaskRequest: vi.fn(),
  requestMoreEvidenceForTaskRequest: vi.fn(),
  resolveActors: vi.fn(async () => ({ actors: [], teams: [] })),
}));
// The hooks import the module paths; forward at call time so the barrel fakes above still apply.
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof barrel.fetchTaskRequests>) =>
    barrel.fetchTaskRequests(...args),
  getTaskRequest: (...args: Parameters<typeof barrel.getTaskRequest>) =>
    barrel.getTaskRequest(...args),
  approveTaskRequest: (...args: Parameters<typeof barrel.approveTaskRequest>) =>
    barrel.approveTaskRequest(...args),
  rejectTaskRequest: (...args: Parameters<typeof barrel.rejectTaskRequest>) =>
    barrel.rejectTaskRequest(...args),
  requestMoreEvidenceForTaskRequest: (
    ...args: Parameters<typeof barrel.requestMoreEvidenceForTaskRequest>
  ) => barrel.requestMoreEvidenceForTaskRequest(...args),
}));
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  convertTaskRequest: (...args: Parameters<typeof barrel.convertTaskRequest>) =>
    barrel.convertTaskRequest(...args),
  linkExistingTask: (...args: Parameters<typeof barrel.linkExistingTask>) =>
    barrel.linkExistingTask(...args),
  listTasks: (...args: Parameters<typeof barrel.listTasks>) => barrel.listTasks(...args),
}));
const candidateRead = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/api/client')>();
  return {
    ...actual,
    apiRequest: (...args: Parameters<typeof actual.apiRequest>) =>
      args[1].startsWith('/actors?workspace=current&taskAssigneeManagedSystemId=')
        ? candidateRead(...args)
        : actual.apiRequest(...args),
  };
});
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  resolveActors: (...args: Parameters<typeof barrel.resolveActors>) =>
    barrel.resolveActors(...args),
}));
vi.mock('../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: (...args: Parameters<typeof barrel.fetchPermissionCheck>) =>
    barrel.fetchPermissionCheck(...args),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => {
    const me = useMe();
    return { ...me, confirmed: me.isSuccess ? me.data : undefined };
  },
}));

function renderRoute(requestedOutcome = requestedOutcome225) {
  taskRequest.requested_outcome = requestedOutcome;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TaskRequestsRoute selectedParam={taskRequest.id} />
    </QueryClientProvider>,
  );
  return { queryClient };
}

async function openConvertForm() {
  renderRoute();
  await screen.findByRole('button', { name: '패널 닫기' });
  fireEvent.click(screen.getByRole('button', { name: 'Task로 전환' }));
  return screen.findByTestId('task-request-convert-title-input');
}

beforeEach(() => {
  api.fetchAnalyticsAreas.mockReset();
  api.fetchAnalyticsAreas.mockResolvedValue({ items: [] });
  api.useFindingDetail.mockReset();
  api.useFindingDetail.mockReturnValue({
    data: { id: taskRequest.source_id, analytics_area_id: null },
    isSuccess: true,
    isError: false,
  });
  api.workspaceActors = [];
  candidateRead.mockReset();
  candidateRead.mockImplementation(async () => ({ data: { actors: api.workspaceActors } }));
  vi.mocked(listMilestones).mockReset();
  toast.success.mockReset();
  vi.mocked(listMilestones).mockImplementation(async (options) => ({
    items: MILESTONES.filter(
      (milestone) => milestone.primary_managed_system_id === options?.managed_system_id,
    ),
  }));
});

describe('TaskRequestsRoute conversion title', () => {
  it('focuses the prefilled title and labels the sole form action Task 만들기', async () => {
    const input = await openConvertForm();
    expect(input).toHaveFocus();
    expect((input as HTMLInputElement).value).not.toBe('');
    expect(screen.getByTestId('task-request-convert-submit')).toHaveTextContent('Task 만들기');
    const decisionSection = screen
      .getByRole('heading', { name: '검토 결정' })
      .closest('section') as HTMLElement;
    const primaryActions = within(decisionSection)
      .getAllByRole('button')
      .filter((button) => button.classList.contains('bg-accent-primary'));
    expect(primaryActions).toEqual([screen.getByTestId('task-request-convert-submit')]);
  });

  it('AC-C6a parses the generated default title with the canonical conversion schema', async () => {
    const input = await openConvertForm();
    expect(
      convertTaskRequestRequestSchema.parse({ title: input.getAttribute('value') }).title,
    ).toHaveLength(taskTitleMaxLength);
  });

  it('AC-C6b shows a truncation marker and character count for a 225-character requested outcome', async () => {
    const input = await openConvertForm();
    expect(input).toHaveValue(
      `${requestedOutcome225.slice(0, taskTitleMaxLength - truncationMarker.length)}${truncationMarker}`,
    );
    expect(screen.getByTestId('task-request-convert-title-count')).toHaveTextContent(
      `${taskTitleMaxLength}/${taskTitleMaxLength}`,
    );
  });

  it('AC-C6c leaves a 69-character requested outcome unchanged', async () => {
    renderRoute(requestedOutcome69);
    await screen.findByRole('button', { name: '패널 닫기' });
    fireEvent.click(screen.getByRole('button', { name: 'Task로 전환' }));
    expect(await screen.findByTestId('task-request-convert-title-input')).toHaveValue(
      requestedOutcome69,
    );
  });

  it('AC-C6d shows an inline error, focuses the title, and makes no API mutation for an over-limit submit', async () => {
    const input = await openConvertForm();
    fireEvent.change(input, { target: { value: overLimitTitle } });
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    expect(await screen.findByTestId('task-request-convert-title-error')).toBeInTheDocument();
    expect(input).toHaveFocus();
    await Promise.resolve();
    expect(api.convertTaskRequest).toHaveBeenCalledTimes(0);
    expect(api.apiClient).toHaveBeenCalledTimes(0);
  });

  it('AC-C6e keeps submit enabled for an over-limit title', async () => {
    const input = await openConvertForm();
    fireEvent.change(input, { target: { value: overLimitTitle } });
    expect(screen.getByTestId('task-request-convert-submit')).toBeEnabled();
  });
});

describe('TaskRequestsRoute conversion priority labels', () => {
  it.each(taskPrioritySchema.options)(
    'renders a display label for priority %s',
    async (priority) => {
      await openConvertForm();

      const options = await readOptions('우선순위');
      expect(
        options.some((option) => option.textContent?.trim() === TASK_PRIORITY_LABELS[priority]),
      ).toBe(true);
      expect(options.some((option) => option.textContent?.trim() === priority)).toBe(false);
    },
  );

  it.each([
    ['자동 배정', {}],
    ['미배정', { assignee_actor_id: null, assignee_team_id: null }],
  ])('submits %s responsibility without conflating omission and null', async (label, expected) => {
    api.convertTaskRequest.mockClear();
    await openConvertForm();
    await chooseOption('담당자', label as string);
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => expect(api.convertTaskRequest).toHaveBeenCalled());
    const body = api.convertTaskRequest.mock.calls[0]?.[1];
    expect(body).toMatchObject(expected);
    if (label === '자동 배정') {
      expect(body).not.toHaveProperty('assignee_actor_id');
      expect(body).not.toHaveProperty('assignee_team_id');
    }
  });

  it.each(['actor', 'team'] as const)(
    'submits an explicit %s assignment with the other destination null',
    async (mode) => {
      const id = '60000000-0000-0000-0000-000000000006';
      if (mode === 'actor') {
        api.workspaceActors = [
          {
            id,
            display_name: '담당 운영자',
            email: 'operator@example.test',
            role_level: 'admin',
            actor_type: 'internal_member',
          },
        ];
      } else {
        // First call feeds the queue's known-team candidates, second the picker's name lookup.
        const resolvedTeam = { actors: [], teams: [{ id, name: '담당팀' }] };
        vi.mocked(resolveActors).mockResolvedValueOnce(resolvedTeam);
        vi.mocked(resolveActors).mockResolvedValueOnce(resolvedTeam);
      }
      api.convertTaskRequest.mockClear();
      await openConvertForm();
      await chooseOption('담당자', mode === 'actor' ? '사용자 지정' : '팀 지정');
      expect(screen.getByTestId('task-request-convert-submit')).toBeDisabled();
      if (mode === 'actor') await chooseOption('담당 사용자', '담당 운영자');
      else await chooseOption('팀 선택', '담당팀');
      expect(screen.queryByRole('textbox', { name: '팀 ID' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('task-request-convert-submit'));
      await waitFor(() => expect(api.convertTaskRequest).toHaveBeenCalled());
      expect(api.convertTaskRequest.mock.calls[0]?.[1]).toMatchObject({
        assignee_actor_id: mode === 'actor' ? id : null,
        assignee_team_id: mode === 'team' ? id : null,
      });
    },
  );

  it('#1159 UX-2 names the cause beside the actor picker when the server rejects the assignee as ineligible for the 시스템', async () => {
    const id = '60000000-0000-0000-0000-000000000006';
    const eligibleActor = {
      id: '70000000-0000-0000-0000-000000000007',
      display_name: '다른 개발자',
      email: 'eligible@example.test',
      role_level: 'developer' as const,
      actor_type: 'internal_member' as const,
    };
    api.workspaceActors = [
      {
        id,
        display_name: '담당 개발자',
        email: 'developer@example.test',
        role_level: 'developer',
        actor_type: 'internal_member',
      },
      eligibleActor,
    ];
    api.convertTaskRequest.mockReset();
    api.convertTaskRequest.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation.failed',
        message: 'invalid responsibility',
        detail: { fields: [{ path: ['assignee_actor_id'], code: 'ineligible_actor' }] },
      }),
    );
    api.convertTaskRequest.mockResolvedValueOnce({ id: 'task-7', display_id: 'TASK-7' });
    await openConvertForm();
    await chooseOption('담당자', '사용자 지정');
    await chooseOption('담당 사용자', '담당 개발자');
    const refresh = deferred<{ data: { actors: typeof api.workspaceActors } }>();
    candidateRead.mockReturnValueOnce(refresh.promise);
    const submit = screen.getByTestId('task-request-convert-submit');
    fireEvent.click(submit);
    const reason = await screen.findByTestId('task-request-convert-assignee-error');
    expect(reason).toHaveTextContent(RESPONSIBILITY_COPY.ineligibleForSystem);
    expect(reason).toHaveAttribute('role', 'alert');
    expect(candidateRead).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('combobox', { name: '담당 사용자' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => refresh.resolve({ data: { actors: [eligibleActor] } }));

    const picker = await screen.findByRole('combobox', { name: '담당 사용자' });
    expect(submit).toBeDisabled();
    const form = submit.closest('form');
    if (!form) throw new Error('Expected the conversion form.');
    await act(async () => { fireEvent.submit(form); });
    expect(api.convertTaskRequest).toHaveBeenCalledTimes(1);
    fireEvent.click(picker);
    expect(screen.queryByRole('option', { name: '담당 개발자' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: eligibleActor.display_name }));
    expect(screen.queryByTestId('task-request-convert-assignee-error')).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
        taskRequest.id,
        expect.objectContaining({ assignee_actor_id: eligibleActor.id }),
        expect.any(String),
      );
    });
  });

  it('#1159 ignores an ineligible-assignee rejection that settles after the assignee changed', async () => {
    const mk = (id: string, name: string) => ({
      id,
      display_name: name,
      email: `${id}@example.test`,
      role_level: 'developer' as const,
      actor_type: 'internal_member' as const,
    });
    api.workspaceActors = [
      mk('60000000-0000-0000-0000-000000000006', '담당 개발자'),
      mk('70000000-0000-0000-0000-000000000007', '다른 개발자'),
    ];
    api.convertTaskRequest.mockReset();
    let reject: (error: Error) => void = () => {};
    api.convertTaskRequest.mockImplementationOnce(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej;
        }),
    );
    await openConvertForm();
    await chooseOption('담당자', '사용자 지정');
    await chooseOption('담당 사용자', '담당 개발자');
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => expect(api.convertTaskRequest).toHaveBeenCalled());
    await chooseOption('담당 사용자', '다른 개발자');
    const picker = screen.getByRole('combobox', { name: '담당 사용자' });
    picker.focus();
    const refresh = deferred<{ data: { actors: typeof api.workspaceActors } }>();
    candidateRead.mockReturnValueOnce(refresh.promise);
    await act(async () => {
      reject(
        new ApiError(422, {
          code: 'validation.failed',
          message: 'invalid responsibility',
          detail: { fields: [{ path: ['assignee_actor_id'], code: 'ineligible_actor' }] },
        }),
      );
    });
    expect(await screen.findByText('담당자 후보를 불러오는 중…', { selector: 'output' })).toBeInTheDocument();
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute('aria-disabled', 'true');
    expect(picker).not.toHaveTextContent('다른 개발자');
    const submit = screen.getByTestId('task-request-convert-submit');
    expect(submit).toBeDisabled();
    expect(screen.queryByTestId('task-request-convert-assignee-error')).not.toBeInTheDocument();
    await act(async () => refresh.resolve({ data: { actors: api.workspaceActors.slice(1) } }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(picker).toHaveFocus();
    expect(picker).toHaveTextContent('다른 개발자');
  });

  it('refreshes the submitted Managed System when a late rejection arrives after the target changed', async () => {
    const actor = {
      id: '60000000-0000-0000-0000-000000000006',
      display_name: '담당 개발자',
      email: 'developer@example.test',
      role_level: 'developer' as const,
      actor_type: 'internal_member' as const,
    };
    const pathFor = (id: string) => `/actors?workspace=current&taskAssigneeManagedSystemId=${id}`;
    const submittedPath = pathFor(taskRequest.primary_managed_system_id);
    const currentPath = pathFor(milestoneOtherSystemId);
    api.workspaceActors = [actor];
    const mutation = deferred<never>();
    api.convertTaskRequest.mockReset().mockReturnValueOnce(mutation.promise);
    const { queryClient } = await openConvertFormReturnsClient();
    await chooseOption('담당자', '사용자 지정');
    await chooseOption('담당 사용자', actor.display_name);
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => expect(api.convertTaskRequest).toHaveBeenCalledTimes(1));

    const updatedRequest = { ...taskRequest, primary_managed_system_id: milestoneOtherSystemId };
    act(() => {
      queryClient.setQueryData(['task-requests', undefined, 'pages', 'approved'], {
        pages: [taskRequestPage([updatedRequest], { status: 'approved' })],
        pageParams: [undefined],
      });
    });
    await waitFor(() => {
      expect(candidateRead.mock.calls.map(([, path]) => path)).toEqual([submittedPath, currentPath]);
      expect(screen.getByRole('combobox', { name: '담당 사용자' })).toHaveTextContent(actor.display_name);
    });
    candidateRead.mockResolvedValueOnce({ data: { actors: [] } });
    await act(async () => {
      mutation.reject(new ApiError(422, {
        code: 'validation.failed',
        message: 'invalid responsibility',
        detail: { fields: [{ path: ['assignee_actor_id'], code: 'ineligible_actor' }] },
      }));
    });

    await waitFor(() => {
      expect(candidateRead.mock.calls.map(([, path]) => path)).toEqual([
        submittedPath, currentPath, submittedPath,
      ]);
    });
    expect(screen.getByRole('combobox', { name: '담당 사용자' })).toHaveTextContent(actor.display_name);
    expect(screen.queryByTestId('task-request-convert-assignee-error')).not.toBeInTheDocument();
  });

  it('submits the selected shared priority, due date, and milestone values unchanged', async () => {
    await openConvertForm();
    await chooseOption('우선순위', TASK_PRIORITY_LABELS.urgent);
    fireEvent.change(screen.getByRole('textbox', { name: '마감일' }), {
      target: { value: '2026-09-30' },
    });
    await chooseOption('마일스톤', milestoneForRequestSystem.title);
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));

    await waitFor(() =>
      expect(api.convertTaskRequest).toHaveBeenCalledWith(
        taskRequest.id,
        {
          title: `${requestedOutcome225.slice(0, taskTitleMaxLength - truncationMarker.length)}${truncationMarker}`,
          priority: 'urgent',
          due_date: '2026-09-30',
          milestone_id: milestoneForRequestSystem.id,
          analytics_area_id: null,
        },
        expect.any(String),
      ),
    );
  });
});

describe('TaskRequestsRoute 분석 영역 inheritance', () => {
  it('AC-681-3 defaults conversion to the source Finding 분석 영역', async () => {
    const analyticsAreaId = '30000000-0000-4000-8000-000000000021';
    api.useFindingDetail.mockReturnValue({
      data: { id: taskRequest.source_id, analytics_area_id: analyticsAreaId },
      isSuccess: true,
      isError: false,
    });
    api.fetchAnalyticsAreas.mockResolvedValue({
      items: [
        {
          id: analyticsAreaId,
          managed_system_id: taskRequest.primary_managed_system_id,
          name: '재무 전환 분석',
          archived_at: null,
        },
      ],
    });
    api.convertTaskRequest.mockResolvedValue({ display_id: 'TASK-7' });

    await openConvertForm();
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));

    await waitFor(() =>
      expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
        taskRequest.id,
        expect.objectContaining({ analytics_area_id: analyticsAreaId }),
        expect.any(String),
      ),
    );
  });

  it('keeps inherited and explicit Area labels through failed reads, and arms only the confirmed choice', async () => {
    const inherited = '30000000-0000-4000-8000-000000000021';
    const explicit = '30000000-0000-4000-8000-000000000022';
    const sourceKey = ['conversion-source-reread'];
    const unavailable = new ApiError(503, { code: 'internal.unexpected', message: 'Unavailable' });
    let sourceFailure = false;
    api.useFindingDetail.mockImplementation(function useSourceFinding() {
      return useQuery({
        queryKey: sourceKey,
        queryFn: async () => {
          if (sourceFailure) throw unavailable;
          return { id: taskRequest.source_id, analytics_area_id: inherited };
        },
      });
    });
    const catalog = { items: [
      { id: inherited, name: 'Inherited Area', archived_at: null, managed_system_id: taskRequest.primary_managed_system_id },
      { id: explicit, name: 'Explicit Area', archived_at: null, managed_system_id: taskRequest.primary_managed_system_id },
    ] };
    api.fetchAnalyticsAreas.mockResolvedValue(catalog);
    api.convertTaskRequest.mockReset().mockResolvedValue({ display_id: 'TASK-7' });
    const { queryClient } = await openConvertFormReturnsClient();
    const picker = screen.getByRole('combobox', { name: '분석 영역' });
    const submit = screen.getByTestId('task-request-convert-submit');
    await waitFor(() => expect(picker).toHaveTextContent('Inherited Area'));

    sourceFailure = true;
    await act(() => queryClient.refetchQueries({ queryKey: sourceKey }));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(picker).toHaveTextContent('Inherited Area');
    const form = submit.closest('form');
    if (!form) throw new Error('Expected a mounted form');
    fireEvent.submit(form);
    expect(api.convertTaskRequest).not.toHaveBeenCalled();

    await chooseOption('분석 영역', 'Explicit Area');
    expect(submit).toBeEnabled();
    api.fetchAnalyticsAreas.mockRejectedValueOnce(unavailable);
    await act(() => queryClient.refetchQueries({ queryKey: analyticsAreasCatalogQuery(taskRequest.primary_managed_system_id).queryKey, exact: true }));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(picker).toHaveTextContent('Explicit Area');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(picker).toHaveTextContent('Explicit Area');
    fireEvent.click(submit);
    await waitFor(() => expect(api.convertTaskRequest).toHaveBeenCalledWith(
      taskRequest.id, expect.objectContaining({ analytics_area_id: explicit }), expect.any(String),
    ));
  });

  it('keeps conversion disabled during a deferred source Finding read until an explicit Area choice', async () => {
    const sourceAreaId = '30000000-0000-4000-8000-000000000021';
    const alternativeAreaId = '30000000-0000-4000-8000-000000000022';
    let settleSourceFinding:
      | ((finding: { id: string; analytics_area_id: string | null }) => void)
      | undefined;
    api.useFindingDetail.mockImplementation(function useDeferredSourceFinding(findingId: string) {
      return useQuery({
        queryKey: ['deferred-source-finding', findingId],
        queryFn: () =>
          new Promise<{ id: string; analytics_area_id: string | null }>((resolve) => {
            settleSourceFinding = resolve;
          }),
      });
    });
    api.fetchAnalyticsAreas.mockResolvedValue({
      items: [
        {
          id: sourceAreaId,
          managed_system_id: taskRequest.primary_managed_system_id,
          name: 'Source Area',
          archived_at: null,
        },
        {
          id: alternativeAreaId,
          managed_system_id: taskRequest.primary_managed_system_id,
          name: 'Alternative Area',
          archived_at: null,
        },
      ],
    });
    api.convertTaskRequest.mockReset().mockResolvedValue({ display_id: 'TASK-7' });

    await openConvertForm();
    await waitFor(() => expect(settleSourceFinding).toEqual(expect.any(Function)));

    const submit = screen.getByTestId('task-request-convert-submit');
    expect(submit).toBeDisabled();
    await chooseOption('분석 영역', 'Alternative Area');
    expect(submit).toBeEnabled();

    if (!settleSourceFinding) throw new Error('Expected a deferred source Finding read.');
    settleSourceFinding({ id: taskRequest.source_id, analytics_area_id: sourceAreaId });
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '분석 영역' })).toHaveTextContent(
        'Alternative Area',
      ),
    );
    fireEvent.click(submit);

    await waitFor(() =>
      expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
        taskRequest.id,
        expect.objectContaining({ analytics_area_id: alternativeAreaId }),
        expect.any(String),
      ),
    );
  });

  it.each([
    ['an alternate Area', 'Alternative Area', '30000000-0000-4000-8000-000000000022'],
    ['explicit None', '없음', null],
  ] as const)(
    'AC-681-3 preserves %s after a same-request refetch and submits that choice',
    async (_choice, label, expectedAreaId) => {
      const sourceAreaId = '30000000-0000-4000-8000-000000000021';
      const alternativeAreaId = '30000000-0000-4000-8000-000000000022';
      api.useFindingDetail.mockReturnValue({
        data: { id: taskRequest.source_id, analytics_area_id: sourceAreaId },
        isSuccess: true,
        isError: false,
      });
      api.fetchAnalyticsAreas.mockResolvedValue({
        items: [
          {
            id: sourceAreaId,
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Source Area',
            archived_at: null,
          },
          {
            id: alternativeAreaId,
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Alternative Area',
            archived_at: null,
          },
        ],
      });
      api.convertTaskRequest.mockReset().mockResolvedValue({ display_id: 'TASK-7' });

      const { queryClient } = await openConvertFormReturnsClient();
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: '분석 영역' })).toHaveTextContent(
          'Source Area',
        );
      });
      await chooseOption('분석 영역', label);

      queryClient.setQueryData(['task-request', taskRequest.id], {
        ...taskRequest,
        updated_at: '2026-07-10T01:00:00.000Z',
      });

      expect(await screen.findByTestId('task-request-convert-title-input')).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: '분석 영역' })).toHaveTextContent(label);
      fireEvent.click(screen.getByTestId('task-request-convert-submit'));

      await waitFor(() =>
        expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
          taskRequest.id,
          expect.objectContaining({ analytics_area_id: expectedAreaId }),
          expect.any(String),
        ),
      );
    },
  );

  it('AC-681-3 resets conversion when selection moves to a different request', async () => {
    const { queryClient } = await openConvertFormReturnsClient();
    queryClient.setQueryData(
      ['task-requests', undefined, 'pages', 'approved'],
      {
        pages: [taskRequestPage([taskRequest, otherTaskRequest], { status: 'approved' })],
        pageParams: [undefined],
      },
      { updatedAt: Date.now() },
    );
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^승인됨/ }));
    fireEvent.click(await screen.findByRole('button', { name: /REQ-43/ }));

    await waitFor(() => {
      expect(screen.queryByTestId('task-request-convert-title-input')).not.toBeInTheDocument();
    });
  });

  it.each([
    ['없음', null],
    ['Current Area', '30000000-0000-4000-8000-000000000024'],
  ] as const)(
    'AC-681-3 requires an explicit %s choice for an archived source Area',
    async (choice, expectedAreaId) => {
      const archivedAreaId = '30000000-0000-4000-8000-000000000023';
      api.useFindingDetail.mockReturnValue({
        data: { id: taskRequest.source_id, analytics_area_id: archivedAreaId },
        isSuccess: true,
        isError: false,
      });
      api.fetchAnalyticsAreas.mockResolvedValue({
        items: [
          {
            id: '30000000-0000-4000-8000-000000000024',
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Current Area',
            archived_at: null,
          },
        ],
      });
      api.convertTaskRequest.mockReset().mockResolvedValue({ display_id: 'TASK-7' });

      await openConvertForm();
      const hint = await screen.findByText(
        '원본 Finding의 분석 영역이 보관되어 있습니다. 다른 분석 영역을 선택하거나 없음을 선택하세요.',
      );
      const areaPicker = screen.getByRole('combobox', { name: '분석 영역' });
      expect(areaPicker).toHaveTextContent('분석 영역 선택 필요');
      expect(areaPicker).toHaveAccessibleDescription(hint.textContent ?? '');
      const submit = screen.getByTestId('task-request-convert-submit');
      expect(submit).toBeDisabled();
      const form = submit.closest('form');
      if (!form) throw new Error('Expected the conversion form.');
      fireEvent.submit(form);
      await act(async () => {
        await Promise.resolve();
      });
      expect(api.convertTaskRequest).not.toHaveBeenCalled();

      await chooseOption('분석 영역', choice);
      expect(submit).toBeEnabled();
      fireEvent.click(submit);

      await waitFor(() =>
        expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
          taskRequest.id,
          expect.objectContaining({ analytics_area_id: expectedAreaId }),
          expect.any(String),
        ),
      );
      expect(api.convertTaskRequest.mock.lastCall?.[1]).not.toMatchObject({
        analytics_area_id: archivedAreaId,
      });
    },
  );

  it('AC-681-3 requires a new Area choice when a previously selected Area disappears', async () => {
    const sourceAreaId = '30000000-0000-4000-8000-000000000021';
    const selectedAreaId = '30000000-0000-4000-8000-000000000022';
    api.useFindingDetail.mockReturnValue({
      data: { id: taskRequest.source_id, analytics_area_id: sourceAreaId },
      isSuccess: true,
      isError: false,
    });
    api.fetchAnalyticsAreas
      .mockResolvedValueOnce({
        items: [
          {
            id: sourceAreaId,
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Source Area',
            archived_at: null,
          },
          {
            id: selectedAreaId,
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Alternative Area',
            archived_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: sourceAreaId,
            managed_system_id: taskRequest.primary_managed_system_id,
            name: 'Source Area',
            archived_at: null,
          },
        ],
      });
    api.convertTaskRequest.mockReset().mockResolvedValue({ display_id: 'TASK-7' });

    const { queryClient } = await openConvertFormReturnsClient();
    await chooseOption('분석 영역', 'Alternative Area');
    await queryClient.invalidateQueries({
      queryKey: ['analytics-areas', 'catalog', taskRequest.primary_managed_system_id],
    });

    const hint = await screen.findByText(
      '선택한 분석 영역을 더 이상 사용할 수 없습니다. 다른 분석 영역을 선택하거나 없음을 선택하세요.',
    );
    const areaPicker = screen.getByRole('combobox', { name: '분석 영역' });
    expect(areaPicker).toHaveTextContent('분석 영역 선택 필요');
    expect(areaPicker).toHaveAccessibleDescription(hint.textContent ?? '');
    const submit = screen.getByTestId('task-request-convert-submit');
    expect(submit).toBeDisabled();
    const form = submit.closest('form');
    if (!form) throw new Error('Expected the conversion form.');
    fireEvent.submit(form);
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.convertTaskRequest).not.toHaveBeenCalled();

    await chooseOption('분석 영역', '없음');
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() =>
      expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
        taskRequest.id,
        expect.objectContaining({ analytics_area_id: null }),
        expect.any(String),
      ),
    );
  });
});

describe('TaskRequestsRoute conversion milestone picker', () => {
  beforeEach(() => {
    api.convertTaskRequest.mockResolvedValue({ display_id: 'TASK-7' });
  });

  it('B3a offers None plus the milestones of the request primary 시스템', async () => {
    await openConvertForm();
    const options = await readOptions('마일스톤');
    const optionNames = options.map((option) => option.textContent?.trim());
    expect(optionNames).toEqual(['없음', milestoneForRequestSystem.title]);
    expect(optionNames).not.toContain(milestoneForOtherSystem.title);
    expect(vi.mocked(listMilestones)).toHaveBeenCalledWith(
      expect.objectContaining({ managed_system_id: taskRequest.primary_managed_system_id }),
    );
  });

  it('B3a submits the selected milestone id to convertTaskRequest', async () => {
    await openConvertForm();
    await chooseOption('마일스톤', milestoneForRequestSystem.title);
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => {
      expect(api.convertTaskRequest).toHaveBeenCalledWith(
        taskRequest.id,
        expect.objectContaining({ milestone_id: milestoneForRequestSystem.id }),
        expect.any(String),
      );
    });
  });

  it('B3a submits milestone_id null when None is selected', async () => {
    await openConvertForm();
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => {
      expect(api.convertTaskRequest).toHaveBeenCalledWith(
        taskRequest.id,
        expect.objectContaining({ milestone_id: null }),
        expect.any(String),
      );
    });
  });

  it.each([
    ['actor', '담당 개발자'],
    ['team', '팀 · 실행팀'],
    ['none', '담당자 없음'],
  ])('reports returned automatic assignee %s and links the Task', async (kind, expected) => {
    api.convertTaskRequest.mockReset().mockResolvedValue({
      id: taskRequest.id,
      display_id: 'TASK-7',
      assignee_actor_id: kind === 'actor' ? taskRequest.requester_actor_id : null,
      assignee_team_id: kind === 'team' ? taskRequest.source_id : null,
    });
    vi.mocked(resolveActors).mockResolvedValue({
      actors: [
        {
          id: taskRequest.requester_actor_id,
          display_name: '담당 개발자',
          email: 'dev@example.com',
        },
      ],
      teams: [{ id: taskRequest.source_id, name: '실행팀' }],
    });
    await openConvertForm();
    expect(screen.getByText('자동 배정은 설정된 기본값을 사용합니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() =>
      expect(toast.success.mock.calls[0]?.[0]).toEqual(
        `Task TASK-7로 전환했습니다. 담당자: ${expected}`,
      ),
    );
    const body = convertTaskRequestRequestSchema.parse(api.convertTaskRequest.mock.calls[0]?.[1]);
    expect(body).not.toHaveProperty('assignee_actor_id');
    expect(toast.success.mock.calls[0]?.[1]).toMatchObject({
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Task 열기', onClick: expect.any(Function) },
    });
  });

  // R2 (Astra P2-3) — after a successful picker read, a denied refetch must
  // win over the data React Query retains: the cached titles leave the
  // options, the denial reason is surfaced (distinct from an empty list), and
  // a selection made from the retained cache cannot be submitted.
  it('hides retained options, shows the denial, and blocks the retained selection after a 403 refetch', async () => {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({
        items: MILESTONES.filter(
          (milestone) =>
            milestone.primary_managed_system_id === taskRequest.primary_managed_system_id,
        ),
      })
      .mockRejectedValue(
        new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
      );
    const { queryClient } = await openConvertFormReturnsClient();
    const select = screen.getByRole('combobox', { name: '마일스톤' });
    await chooseOption('마일스톤', milestoneForRequestSystem.title);

    await queryClient.invalidateQueries({
      queryKey: ['milestones', taskRequest.primary_managed_system_id],
    });
    // The retained titles leave the UI, and the denial is distinguishable
    // from an empty list.
    expect(await screen.findByText('권한이 없습니다.')).toBeInTheDocument();
    fireEvent.click(select);
    expect(
      screen.queryByRole('option', { name: milestoneForRequestSystem.title }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

    // The retained selection cannot ride: submitting it would convert with a
    // Milestone the actor can no longer even see. (Call history accumulates
    // across tests in this file, so assert on the delta.)
    const callsBeforeSubmit = api.convertTaskRequest.mock.calls.length;
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await Promise.resolve();
    expect(api.convertTaskRequest.mock.calls.length).toBe(callsBeforeSubmit);
  });

  it('shows generic unavailability distinctly and still converts with an explicit None', async () => {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({
        items: MILESTONES.filter(
          (milestone) =>
            milestone.primary_managed_system_id === taskRequest.primary_managed_system_id,
        ),
      })
      .mockRejectedValue(new ApiError(500, { code: 'internal.unexpected', message: 'boom' }));
    const { queryClient } = await openConvertFormReturnsClient();
    await chooseOption('마일스톤', milestoneForRequestSystem.title);

    await queryClient.invalidateQueries({
      queryKey: ['milestones', taskRequest.primary_managed_system_id],
    });

    // A generic outage is not a permission denial.
    expect(await screen.findByText('마일스톤 목록을 불러올 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();

    // None is an explicit choice, not a retained selection: the form stays
    // usable and converts without a Milestone.
    await chooseOption('마일스톤', '없음');
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => {
      expect(api.convertTaskRequest).toHaveBeenCalledWith(
        taskRequest.id,
        expect.objectContaining({ milestone_id: null }),
        expect.any(String),
      );
    });
  });

  // R2 followup (midreview P2) — with the options suppressed, the native
  // select silently falls back to its first option (None) while the
  // controlled value still names the removed Milestone: the visible choice
  // lies, the guard blocks submission, and a real user cannot pick None
  // again because it is already displayed. The unavailable selection keeps a
  // disabled slot (never its identity) so the select is honest and choosing
  // None is a real, reachable change.
  it('shows the unavailable selection honestly and lets the user deliberately fall back to None', async () => {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({
        items: MILESTONES.filter(
          (milestone) =>
            milestone.primary_managed_system_id === taskRequest.primary_managed_system_id,
        ),
      })
      .mockRejectedValue(
        new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
      );
    const { queryClient } = await openConvertFormReturnsClient();
    const select = screen.getByRole('combobox', { name: '마일스톤' });
    await chooseOption('마일스톤', milestoneForRequestSystem.title);

    await queryClient.invalidateQueries({
      queryKey: ['milestones', taskRequest.primary_managed_system_id],
    });
    expect(await screen.findByText('권한이 없습니다.')).toBeInTheDocument();

    // The held selection keeps a disabled, identity-free slot: the select
    // shows what is actually held instead of pretending it is None.
    fireEvent.click(select);
    const unavailable = await screen.findByRole('option', { name: '확인할 수 없음' });
    expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    expect(unavailable.textContent).not.toContain(milestoneForRequestSystem.title);
    expect(unavailable.textContent).not.toContain('MLS-3001');
    expect(select).toHaveValue(milestoneForRequestSystem.id);

    // A real user recovers by choosing None while the held selection is
    // displayed as unavailable.
    fireEvent.click(screen.getByRole('option', { name: '없음' }));
    expect(select).toHaveValue('');
    fireEvent.click(select);
    expect(screen.queryByRole('option', { name: '확인할 수 없음' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

    // The deliberate None converts with an explicit null payload.
    const callsBeforeSubmit = api.convertTaskRequest.mock.calls.length;
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => {
      expect(api.convertTaskRequest.mock.calls.length).toBe(callsBeforeSubmit + 1);
    });
    expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
      taskRequest.id,
      expect.objectContaining({ milestone_id: null }),
      expect.any(String),
    );
  });

  // R4 (Astra P2-2) — a successful refresh may legitimately omit the selected
  // Milestone (the list filters rows the actor can no longer see) without any
  // error: the option disappears but the held id used to survive invisibly
  // and submission still sent it. It is treated exactly like the error-path
  // unavailable selection: identity-free placeholder, blocked submit, and an
  // explicit None recovers.
  it('treats a selection omitted by a successful refetch as unavailable and blocks submit', async () => {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({
        items: MILESTONES.filter(
          (milestone) =>
            milestone.primary_managed_system_id === taskRequest.primary_managed_system_id,
        ),
      })
      .mockResolvedValue({ items: [] });
    const { queryClient } = await openConvertFormReturnsClient();
    const select = screen.getByRole('combobox', { name: '마일스톤' });
    await chooseOption('마일스톤', milestoneForRequestSystem.title);

    await queryClient.invalidateQueries({
      queryKey: ['milestones', taskRequest.primary_managed_system_id],
    });

    // The row is gone from a 200 response: the held selection keeps its
    // identity-free slot and the select stays honest.
    await waitFor(() => {
      expect(
        screen.queryByRole('option', { name: milestoneForRequestSystem.title }),
      ).not.toBeInTheDocument();
    });
    fireEvent.click(select);
    const unavailable = await screen.findByRole('option', { name: '확인할 수 없음' });
    expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    expect(unavailable.textContent).not.toContain(milestoneForRequestSystem.title);
    expect(select).toHaveValue(milestoneForRequestSystem.id);

    // Submitting the invisible held id is blocked; explicit None converts.
    const callsBeforeSubmit = api.convertTaskRequest.mock.calls.length;
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await Promise.resolve();
    expect(api.convertTaskRequest.mock.calls.length).toBe(callsBeforeSubmit);

    fireEvent.click(screen.getByRole('option', { name: '없음' }));
    expect(select).toHaveValue('');
    fireEvent.click(screen.getByTestId('task-request-convert-submit'));
    await waitFor(() => {
      expect(api.convertTaskRequest.mock.calls.length).toBe(callsBeforeSubmit + 1);
    });
    expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
      taskRequest.id,
      expect.objectContaining({ milestone_id: null }),
      expect.any(String),
    );
  });
});

async function openConvertFormReturnsClient() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  taskRequest.requested_outcome = requestedOutcome225;
  render(
    <QueryClientProvider client={queryClient}>
      <TaskRequestsRoute selectedParam={taskRequest.id} />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: '패널 닫기' });
  fireEvent.click(screen.getByRole('button', { name: 'Task로 전환' }));
  await screen.findByTestId('task-request-convert-title-input');
  return { queryClient };
}

it('names a default team candidate absent from every queue row', async () => {
  const id = '80000000-0000-4000-8000-000000000008';
  const resolve = vi.mocked(resolveActors).getMockImplementation();
  vi.mocked(fetchManagedSystems).mockResolvedValueOnce({
    total: 1,
    items: [
      {
        id: taskRequest.primary_managed_system_id,
        name: 'Billing Ops',
        default_owner_team_id: id,
      } as Awaited<ReturnType<typeof fetchManagedSystems>>['items'][number],
    ],
  });
  vi.mocked(resolveActors).mockImplementation(async ({ teamIds }) => ({
    actors: [],
    teams: teamIds?.includes(id) ? [{ id, name: '후보 운영팀' }] : [],
  }));
  try {
    await openConvertForm();
    await chooseOption('담당자', '팀 지정');
    fireEvent.click(screen.getByRole('combobox', { name: '팀 선택' }));
    expect(await screen.findByRole('option', { name: '후보 운영팀' })).toBeInTheDocument();
  } finally {
    if (resolve) vi.mocked(resolveActors).mockImplementation(resolve);
  }
});

it('uses the scoped response instead of the workspace directory for conversion assignees', async () => {
  api.workspaceActors = [
    { id: '60000000-0000-4000-8000-000000000011', display_name: '운영 관리자', email: 'admin@example.test', role_level: 'admin', actor_type: 'internal_member' },
    { id: '60000000-0000-4000-8000-000000000012', display_name: '담당 개발자', email: 'dev@example.test', role_level: 'developer', actor_type: 'internal_member' },
    { id: '60000000-0000-4000-8000-000000000013', display_name: '일반 사용자', email: 'user@example.test', role_level: 'user', actor_type: 'internal_member' },
    { id: '60000000-0000-4000-8000-000000000014', display_name: '시스템 감사 계정', email: 'system@platform.local', role_level: 'admin', actor_type: 'internal_member' },
    { id: '60000000-0000-4000-8000-000000000015', display_name: '배치 시스템', email: 'batch@example.test', role_level: 'admin', actor_type: 'system' },
    { id: '60000000-0000-4000-8000-000000000016', display_name: '다른 시스템 개발자', email: 'other@example.test', role_level: 'developer', actor_type: 'internal_member' },
  ];
  candidateRead.mockResolvedValue({ data: { actors: api.workspaceActors.slice(0, 2) } });
  await openConvertForm();
  await chooseOption('담당자', '사용자 지정');
  const options = (await readOptions('담당 사용자')).map((option) => option.textContent?.trim());
  expect(options).toEqual(['사용자 선택', '운영 관리자', '담당 개발자']);
});

it('blocks conversion when a selected assignee drops out of the assignable list after refresh', async () => {
  const adminId = '60000000-0000-4000-8000-000000000011';
  const devId = '60000000-0000-4000-8000-000000000012';
  api.workspaceActors = [
    { id: adminId, display_name: '운영 관리자', email: 'admin@example.test', role_level: 'admin', actor_type: 'internal_member' },
    { id: devId, display_name: '담당 개발자', email: 'dev@example.test', role_level: 'developer', actor_type: 'internal_member' },
  ];
  const { queryClient } = await openConvertFormReturnsClient();
  await chooseOption('담당자', '사용자 지정');
  await chooseOption('담당 사용자', '담당 개발자');

  // The target system's refreshed candidate response omits the selected developer.
  candidateRead.mockResolvedValue({ data: { actors: api.workspaceActors.filter((actor) => actor.id !== devId) } });
  await queryClient.invalidateQueries();

  const submitBtn = screen.getByTestId('task-request-convert-submit');
  await waitFor(() => {
    expect(submitBtn).toBeDisabled();
  });
  expect(screen.getByTestId('task-request-convert-assignee-error')).toBeInTheDocument();

  const callsBefore = api.convertTaskRequest.mock.calls.length;
  fireEvent.click(submitBtn);
  const form = submitBtn.closest('form');
  expect(form).not.toBeNull();
  if (form) fireEvent.submit(form);
  await Promise.resolve();
  expect(api.convertTaskRequest.mock.calls.length).toBe(callsBefore);

  // Choosing a valid actor re-enables conversion and submits that actor.
  await chooseOption('담당 사용자', '운영 관리자');
  await waitFor(() => {
    expect(submitBtn).toBeEnabled();
  });
  fireEvent.click(submitBtn);
  await waitFor(() => {
    expect(api.convertTaskRequest.mock.calls.length).toBe(callsBefore + 1);
  });
  expect(api.convertTaskRequest).toHaveBeenLastCalledWith(
    taskRequest.id,
    expect.objectContaining({ assignee_actor_id: adminId }),
    expect.any(String),
  );
});

it('reports a failed system-scoped assignee lookup and retries it in the conversion form', async () => {
  const candidatePath = `/actors?workspace=current&taskAssigneeManagedSystemId=${taskRequest.primary_managed_system_id}`;
  const actor = {
    id: '60000000-0000-4000-8000-000000000019',
    display_name: '전환 가능 담당자',
    email: 'assignable@example.test',
    role_level: 'developer',
    actor_type: 'internal_member',
  };
  const read = vi.fn()
    .mockRejectedValueOnce(new Error('Synthetic candidate read failed'))
    .mockResolvedValue({ data: { actors: [actor] } });
  candidateRead.mockImplementation(read);
  await openConvertForm();
  await chooseOption('담당자', '사용자 지정');

  expect(await screen.findByText('담당자 후보를 불러오지 못했습니다.')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '담당 사용자' })).not.toBeInTheDocument();
  expect(screen.getByTestId('task-request-convert-submit')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  fireEvent.click(await screen.findByRole('combobox', { name: '담당 사용자' }));
  expect(await screen.findByRole('option', { name: actor.display_name })).toBeInTheDocument();
  expect(read.mock.calls.map(([method, path]) => [method, path])).toEqual([
    ['GET', candidatePath],
    ['GET', candidatePath],
  ]);
});

it('hides cached choices while opening the explicit assignee picker refreshes them', async () => {
  const cachedActor = {
    id: '60000000-0000-4000-8000-000000000019',
    display_name: 'Cached Developer',
    email: 'cached@example.test',
    role_level: 'developer' as const,
    actor_type: 'internal_member' as const,
  };
  const { queryClient } = await openConvertFormReturnsClient();
  queryClient.setQueryData(
    ['task-assignee-candidates', taskRequest.workspace_id, taskRequest.primary_managed_system_id],
    [cachedActor],
  );
  const refresh = deferred<{ data: { actors: typeof api.workspaceActors } }>();
  candidateRead.mockReturnValueOnce(refresh.promise);
  await chooseOption('담당자', '사용자 지정');

  expect(await screen.findByText('담당자 후보를 불러오는 중…', { selector: 'output' })).toBeInTheDocument();
  const picker = screen.getByRole('combobox', { name: '담당 사용자' });
  picker.focus();
  expect(picker).toHaveFocus();
  expect(picker).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(picker);
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  await act(async () => refresh.resolve({ data: { actors: [] } }));
  await waitFor(() => expect(picker).not.toHaveAttribute('aria-disabled'));
  expect(picker).toHaveFocus();
  expect((await readOptions('담당 사용자')).map((option) => option.textContent)).toEqual(['사용자 선택']);
});

it.each(['success', 'failure with picker focused', 'failure after Tab'] as const)(
  'keeps the assignee field focus safe on tab-return refresh: %s',
  async (outcome) => {
    const user = userEvent.setup();
    const actor = {
      id: '60000000-0000-4000-8000-000000000019',
      display_name: 'Current Developer',
      email: 'current@example.test',
      role_level: 'developer' as const,
      actor_type: 'internal_member' as const,
    };
    api.workspaceActors = [actor];
    api.convertTaskRequest.mockClear();
    await openConvertForm();
    await chooseOption('담당자', '사용자 지정');
    await chooseOption('담당 사용자', actor.display_name);
    const picker = screen.getByRole('combobox', { name: '담당 사용자' });
    const submit = screen.getByTestId('task-request-convert-submit');
    const form = submit.closest('form');
    if (!form) throw new Error('Expected the conversion form.');
    expect(submit).toBeEnabled();
    picker.focus();
    const refresh = deferred<{ data: { actors: typeof api.workspaceActors } }>();
    candidateRead.mockReturnValueOnce(refresh.promise);

    try {
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      expect(await screen.findByText('담당자 후보를 불러오는 중…', { selector: 'output' })).toBeInTheDocument();
      expect(picker).toHaveFocus();
      expect(picker).toHaveAttribute('aria-busy', 'true');
      expect(picker).not.toHaveTextContent(actor.display_name);
      await user.keyboard('{Enter}[Space]{ArrowDown}');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(submit).toBeDisabled();
      fireEvent.submit(form);
      expect(api.convertTaskRequest).not.toHaveBeenCalled();

      if (outcome === 'success') {
        await act(async () => refresh.resolve({ data: { actors: [actor] } }));
        await waitFor(() => expect(submit).toBeEnabled());
        expect(picker).toHaveFocus();
        expect(picker).toHaveTextContent(actor.display_name);
      } else {
        const nextControl = screen.getByRole('combobox', { name: '분석 영역' });
        if (outcome === 'failure after Tab') {
          await user.tab();
          expect(nextControl).toHaveFocus();
        }
        await act(async () => refresh.reject(new Error('Synthetic candidate refresh failed')));
        expect(await screen.findByText('담당자 후보를 불러오지 못했습니다.')).toBeInTheDocument();
        expect(picker).toBeInTheDocument();
        expect(picker).toHaveAttribute('aria-disabled', 'true');
        expect(picker).not.toHaveTextContent(actor.display_name);
        expect(submit).toBeDisabled();
        expect(outcome === 'failure after Tab' ? nextControl : picker).toHaveFocus();
      }
    } finally {
      focusManager.setFocused(undefined);
    }
  },
);

it.each(['stay at Retry', 'tab away'])('preserves keyboard focus when candidates retry and users %s', async (action) => {
  const user = userEvent.setup();
  const refresh = deferred<{ data: { actors: typeof api.workspaceActors } }>();
  candidateRead
    .mockRejectedValueOnce(new Error('Synthetic candidate read failed'))
    .mockReturnValueOnce(refresh.promise);
  await openConvertForm();
  await chooseOption('담당자', '사용자 지정');
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  retry.focus();
  await user.keyboard('{Enter}');

  expect(await screen.findByText('담당자 후보를 불러오는 중…')).toBeInTheDocument();
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  const nextControl = screen.getByRole('combobox', { name: '분석 영역' });
  if (action === 'tab away') {
    await user.tab();
    expect(nextControl).toHaveFocus();
  }

  await act(async () => refresh.resolve({ data: { actors: [] } }));
  const picker = await screen.findByRole('combobox', { name: '담당 사용자' });
  expect(action === 'stay at Retry' ? picker : nextControl).toHaveFocus();
});

describe('TaskRequestConversionForm automatic assignee preview (#4037 6-03)', () => {
  const DEFAULT_ACTOR_ID = '70000000-0000-4000-8000-000000000071';
  const MS_TEAM_ID = '70000000-0000-4000-8000-000000000072';
  const AREA_TEAM_ID = '70000000-0000-4000-8000-000000000073';
  const AREA_ID = '70000000-0000-4000-8000-000000000074';
  const atConversion = '담당자는 Task로 전환할 때 결정됩니다.';

  it.each([
    {
      label: 'Managed System default owner actor',
      system: { default_owner_actor_id: DEFAULT_ACTOR_ID, default_owner_team_id: null },
      selectArea: false,
      expected: '예상 배정: 기본 담당자 (시스템 기본 담당자)',
    },
    {
      label: 'Managed System default owner team',
      system: { default_owner_actor_id: null, default_owner_team_id: MS_TEAM_ID },
      selectArea: false,
      expected: atConversion,
    },
    {
      label: 'Analytics Area owner team fallback when system has no default owner',
      system: { default_owner_actor_id: null, default_owner_team_id: null },
      selectArea: true,
      expected: atConversion,
    },
    {
      label: 'unassigned fallback when neither system nor area sets a default owner',
      system: { default_owner_actor_id: null, default_owner_team_id: null },
      selectArea: false,
      expected: '배정할 수 있는 기본 담당자가 없어 담당자 없음으로 전환될 것으로 예상됩니다.',
    },
    {
      label: 'area team after a default owner outside the candidate list',
      system: { default_owner_actor_id: DEFAULT_ACTOR_ID, default_owner_team_id: null },
      selectArea: true,
      eligibleActor: false,
      expected: atConversion,
    },
    {
      label: 'team without current eligibility',
      system: { default_owner_actor_id: null, default_owner_team_id: MS_TEAM_ID },
      selectArea: false,
      expected: atConversion,
    },
    {
      label: 'unavailable assignee candidates',
      system: { default_owner_actor_id: DEFAULT_ACTOR_ID, default_owner_team_id: null },
      selectArea: false,
      readFails: true,
      expected: atConversion,
    },
  ])('previews $label under automatic assignment', async ({
    system, selectArea, expected, eligibleActor = true, readFails = false,
  }) => {
    if (readFails) candidateRead.mockRejectedValue(new Error('Candidate list unavailable'));
    else if (eligibleActor) candidateRead.mockResolvedValue({
      data: { actors: [{
        id: DEFAULT_ACTOR_ID,
        display_name: '기본 담당자',
        email: 'owner@example.com',
        role_level: 'developer',
        actor_type: 'internal_member',
      }] },
    });
    vi.mocked(fetchManagedSystems).mockResolvedValue({
      items: [
        {
          id: taskRequest.primary_managed_system_id,
          workspace_id: taskRequest.workspace_id,
          slug: 'billing-ops',
          name: 'Billing Ops',
          external_key: null,
          default_owner_actor_id: system.default_owner_actor_id,
          default_owner_team_id: system.default_owner_team_id,
          default_reviewer_actor_id: null,
          default_reviewer_team_id: null,
          archived_at: null,
          archived_by_actor_id: null,
          created_at: '2026-07-10T00:00:00.000Z',
          updated_at: '2026-07-10T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    api.fetchAnalyticsAreas.mockResolvedValue({
      items: [
        {
          id: AREA_ID,
          workspace_id: taskRequest.workspace_id,
          managed_system_id: taskRequest.primary_managed_system_id,
          slug: 'billing-area',
          name: '정산 분석',
          owner_team_id: AREA_TEAM_ID,
          archived_at: null,
          archived_by_actor_id: null,
          created_at: '2026-07-10T00:00:00.000Z',
          updated_at: '2026-07-10T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    vi.mocked(resolveActors).mockResolvedValue({
      actors: [{ id: DEFAULT_ACTOR_ID, display_name: '기본 담당자', email: 'owner@example.com' }],
      teams: [
        { id: MS_TEAM_ID, name: '시스템 담당 팀' },
        { id: AREA_TEAM_ID, name: '영역 담당 팀' },
      ],
    });

    await openConvertForm();
    if (selectArea) {
      await chooseOption('분석 영역', '정산 분석');
    }

    if (system.default_owner_actor_id) {
      await waitFor(() => expect(candidateRead).toHaveBeenCalled());
    }
    await waitFor(() => {
      expect(screen.getByTestId('task-request-convert-automatic-target')).toHaveTextContent(expected);
    });
  });
});

describe('Task Request automatic preview catalog freshness', () => {
  const previousActorId = '70000000-0000-4000-8000-000000000081';
  const currentActorId = '70000000-0000-4000-8000-000000000082';
  const areaId = '70000000-0000-4000-8000-000000000083';
  const areaTeamId = '70000000-0000-4000-8000-000000000084';
  const systemId = taskRequest.primary_managed_system_id;
  const atConversion = '담당자는 Task로 전환할 때 결정됩니다.';
  const updatedActor = '예상 배정: 새 기본 담당자 (시스템 기본 담당자)';
  const previewId = 'task-request-convert-automatic-target';
  const systemRead = vi.mocked(fetchManagedSystems);

  beforeEach(() => {
    systemRead.mockReset();
  });

  function systems(actorId: string | null) {
    return {
      items: [{
        id: systemId,
        workspace_id: taskRequest.workspace_id,
        slug: 'billing-ops',
        name: 'Billing Ops',
        external_key: null,
        default_owner_actor_id: actorId,
        default_owner_team_id: null,
        default_reviewer_actor_id: null,
        default_reviewer_team_id: null,
        archived_at: null,
        archived_by_actor_id: null,
        created_at: taskRequest.created_at,
        updated_at: taskRequest.updated_at,
      }],
      total: 1,
    };
  }

  function areas(teamId: string | null) {
    return {
      items: [{
        id: areaId,
        workspace_id: taskRequest.workspace_id,
        managed_system_id: systemId,
        slug: 'billing-area',
        name: '정산 분석',
        owner_team_id: teamId,
        archived_at: null,
        archived_by_actor_id: null,
        created_at: taskRequest.created_at,
        updated_at: taskRequest.updated_at,
      }],
      total: 1,
    };
  }

  async function renderWithWarmCatalogs(actorId: string | null) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const warmCache = { updatedAt: Date.now() - 60_000 };
    queryClient.setQueryData(managedSystemsCatalogQuery().queryKey, systems(actorId), warmCache);
    queryClient.setQueryData(analyticsAreasCatalogQuery(systemId).queryKey, areas(null), warmCache);
    api.workspaceActors = [
      {
        id: previousActorId,
        display_name: '이전 기본 담당자',
        email: 'previous@example.com',
        role_level: 'developer',
        actor_type: 'internal_member',
      },
      {
        id: currentActorId,
        display_name: '새 기본 담당자',
        email: 'current@example.com',
        role_level: 'developer',
        actor_type: 'internal_member',
      },
    ];
    const frames: string[] = [];
    render(
      <Profiler id="task-request-conversion" onRender={() => {
        const preview = screen.queryByTestId(previewId)?.textContent;
        if (preview) frames.push(preview);
      }}>
        <QueryClientProvider client={queryClient}>
          <TaskRequestsRoute selectedParam={taskRequest.id} />
        </QueryClientProvider>
      </Profiler>,
    );
    await screen.findByRole('button', { name: '패널 닫기' });
    return { frames, queryClient };
  }

  function toggleConversion() {
    fireEvent.click(screen.getByRole('button', { name: 'Task로 전환' }));
  }

  it('uses the updated default actor and never previews the cached actor', async () => {
    const system = deferred<ReturnType<typeof systems>>();
    const area = deferred<ReturnType<typeof areas>>();
    systemRead.mockReturnValueOnce(system.promise);
    api.fetchAnalyticsAreas.mockReturnValueOnce(area.promise);
    const { frames } = await renderWithWarmCatalogs(previousActorId);

    toggleConversion();
    expect(await screen.findByTestId(previewId)).toHaveTextContent(atConversion);
    expect(screen.getByTestId('task-request-convert-submit')).toBeEnabled();
    expect(candidateRead).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(systemRead).toHaveBeenCalledTimes(1);
      expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(1);
    });

    await act(async () => system.resolve(systems(currentActorId)));
    await waitFor(() => expect(candidateRead).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);
    await act(async () => area.resolve(areas(null)));

    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    expect(frames[0]).toBe(atConversion);
    expect(frames.every((frame) => frame === atConversion || frame === updatedActor)).toBe(true);
  });

  it('does not preview unassigned while the current Analytics Area owner team is loading', async () => {
    api.useFindingDetail.mockReturnValue({
      data: { id: taskRequest.source_id, analytics_area_id: areaId },
      isSuccess: true,
      isError: false,
    });
    const area = deferred<ReturnType<typeof areas>>();
    systemRead.mockResolvedValueOnce(systems(null));
    api.fetchAnalyticsAreas.mockReturnValueOnce(area.promise);
    const { frames } = await renderWithWarmCatalogs(null);

    toggleConversion();
    expect(await screen.findByTestId(previewId)).toHaveTextContent(atConversion);
    expect(screen.getByTestId('task-request-convert-submit')).toBeEnabled();
    await waitFor(() => expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(1));
    await act(async () => area.resolve(areas(areaTeamId)));
    expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);
    expect(frames.every((frame) => frame === atConversion)).toBe(true);
  });

  it.each(['system', 'area'] as const)(
    'keeps the preview generic when the %s catalog refresh returns 500',
    async (failingCatalog) => {
      api.useFindingDetail.mockReturnValue({
        data: { id: taskRequest.source_id, analytics_area_id: areaId },
        isSuccess: true,
        isError: false,
      });
      const error = new ApiError(500, { code: 'internal.unexpected', message: 'Catalog unavailable' });
      const system = deferred<ReturnType<typeof systems>>();
      const area = deferred<ReturnType<typeof areas>>();
      systemRead.mockReturnValueOnce(system.promise);
      api.fetchAnalyticsAreas.mockReturnValueOnce(area.promise);
      const { frames, queryClient } = await renderWithWarmCatalogs(previousActorId);

      toggleConversion();
      expect(await screen.findByTestId(previewId)).toHaveTextContent(atConversion);
      expect(candidateRead).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(systemRead).toHaveBeenCalledTimes(1);
        expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        if (failingCatalog === 'system') {
          area.resolve(areas(null));
          system.reject(error);
        } else {
          system.resolve(systems(previousActorId));
          area.reject(error);
        }
      });
      await waitFor(() => {
        expect(queryClient.getQueryCache().findAll().some((query) => query.state.error === error)).toBe(true);
      });
      expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);
      expect(screen.getByTestId('task-request-convert-submit')).toBeEnabled();
      expect(screen.getByRole('combobox', { name: '분석 영역' })).toHaveTextContent('정산 분석');
      expect(frames.every((frame) => frame === atConversion)).toBe(true);
    },
  );

  it('refreshes both catalogs each time automatic conversion opens', async () => {
    systemRead.mockResolvedValueOnce(systems(currentActorId)).mockResolvedValueOnce(systems(currentActorId));
    api.fetchAnalyticsAreas.mockResolvedValue(areas(null));
    await renderWithWarmCatalogs(previousActorId);

    toggleConversion();
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    toggleConversion();
    expect(screen.queryByTestId(previewId)).not.toBeInTheDocument();
    toggleConversion();
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    expect(systemRead).toHaveBeenCalledTimes(2);
    expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(2);
  });

  it.each(['reopening', 'returning from manual assignment'] as const)(
    'ignores in-flight catalog responses after %s',
    async (transition) => {
      const oldSystem = deferred<ReturnType<typeof systems>>();
      const newSystem = deferred<ReturnType<typeof systems>>();
      const oldArea = deferred<ReturnType<typeof areas>>();
      const newArea = deferred<ReturnType<typeof areas>>();
      systemRead.mockReturnValueOnce(oldSystem.promise).mockReturnValueOnce(newSystem.promise);
      api.fetchAnalyticsAreas.mockReturnValueOnce(oldArea.promise).mockReturnValueOnce(newArea.promise);
      const { frames } = await renderWithWarmCatalogs(previousActorId);

      toggleConversion();
      await waitFor(() => {
        expect(systemRead).toHaveBeenCalledTimes(1);
        expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(1);
      });

      if (transition === 'returning from manual assignment') {
        await chooseOption('담당자', '미배정');
        toggleConversion();
        toggleConversion();
        await chooseOption('담당자', '자동 배정');
      } else {
        toggleConversion();
        toggleConversion();
      }
      expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);

      await act(async () => {
        oldSystem.resolve(systems(previousActorId));
        oldArea.resolve(areas(null));
      });
      await waitFor(() => {
        expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);
        expect(systemRead).toHaveBeenCalledTimes(2);
        expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(2);
      });

      await act(async () => {
        newSystem.resolve(systems(currentActorId));
        newArea.resolve(areas(null));
      });
      expect(await screen.findByText(updatedActor)).toBeInTheDocument();
      expect(frames.every((frame) => frame === atConversion || frame === updatedActor)).toBe(true);
    },
  );

  it('restarts in-flight shared picker reads when switching to automatic', async () => {
    const oldArea = deferred<ReturnType<typeof areas>>();
    const newArea = deferred<ReturnType<typeof areas>>();
    const oldCandidates = deferred<{ data: { actors: typeof api.workspaceActors } }>();
    const newCandidates = deferred<{ data: { actors: typeof api.workspaceActors } }>();
    systemRead.mockResolvedValueOnce(systems(null)).mockResolvedValueOnce(systems(currentActorId));
    api.fetchAnalyticsAreas.mockResolvedValueOnce(areas(null))
      .mockReturnValueOnce(oldArea.promise).mockReturnValueOnce(newArea.promise);
    candidateRead.mockReturnValueOnce(oldCandidates.promise).mockReturnValueOnce(newCandidates.promise);
    const { frames, queryClient } = await renderWithWarmCatalogs(previousActorId);

    toggleConversion();
    await screen.findByText('배정할 수 있는 기본 담당자가 없어 담당자 없음으로 전환될 것으로 예상됩니다.');
    await chooseOption('담당자', '사용자 지정');
    act(() => {
      void queryClient.invalidateQueries({ queryKey: analyticsAreasCatalogQuery(systemId).queryKey, exact: true });
    });
    await waitFor(() => {
      expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(2);
      expect(candidateRead).toHaveBeenCalledTimes(1);
    });

    frames.length = 0;
    await chooseOption('담당자', '자동 배정');
    await act(async () => {
      oldArea.resolve(areas(null));
      const actors = api.workspaceActors.map((actor) =>
        actor.id === currentActorId ? { ...actor, display_name: '이전 기본 담당자' } : actor,
      );
      oldCandidates.resolve({ data: { actors } });
    });
    await waitFor(() => {
      expect(screen.getByTestId(previewId)).toHaveTextContent(atConversion);
      expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(3);
      expect(candidateRead).toHaveBeenCalledTimes(2);
    });

    const refreshedArea = areas(null);
    await act(async () => {
      newArea.resolve({
        ...refreshedArea,
        items: refreshedArea.items.map((area) => ({ ...area, name: '새 정산 분석' })),
      });
      newCandidates.resolve({ data: { actors: api.workspaceActors } });
    });
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    expect(frames.every((frame) => frame === atConversion || frame === updatedActor)).toBe(true);
    await chooseOption('분석 영역', '새 정산 분석');
    expect(screen.getByRole('combobox', { name: '분석 영역' })).toHaveTextContent('새 정산 분석');
  });

  it('skips the preview reads when reopened in manual mode and refreshes when switching back', async () => {
    systemRead.mockResolvedValueOnce(systems(currentActorId)).mockResolvedValueOnce(systems(currentActorId));
    api.fetchAnalyticsAreas.mockResolvedValue(areas(null));
    await renderWithWarmCatalogs(previousActorId);

    toggleConversion();
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    await chooseOption('담당자', '사용자 지정');
    toggleConversion();
    toggleConversion();
    expect(await screen.findByRole('combobox', { name: '담당 사용자' })).toBeInTheDocument();
    expect(systemRead).toHaveBeenCalledTimes(1);
    expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(1);

    await chooseOption('담당자', '자동 배정');
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    expect(systemRead).toHaveBeenCalledTimes(2);
    expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(2);
  });

  it('refreshes both catalogs when returning to automatic after a failed picker read', async () => {
    systemRead.mockResolvedValue(systems(currentActorId));
    api.fetchAnalyticsAreas.mockResolvedValue(areas(null));
    const { queryClient } = await renderWithWarmCatalogs(previousActorId);
    toggleConversion();
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
    await chooseOption('담당자', '미배정');

    api.fetchAnalyticsAreas.mockRejectedValueOnce(
      new ApiError(500, { code: 'internal.unexpected', message: 'Catalog unavailable' }),
    );
    await act(async () => queryClient.invalidateQueries({
      queryKey: analyticsAreasCatalogQuery(systemId).queryKey,
      exact: true,
    }));
    expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(2);

    await chooseOption('담당자', '자동 배정');
    await waitFor(() => expect(api.fetchAnalyticsAreas).toHaveBeenCalledTimes(3));
    expect(systemRead).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(updatedActor)).toBeInTheDocument();
  });
});
