import { personStates, testPersonId } from '../../../../../test/person-states';
import { resolveActors } from '../../../../../lib/api';
import { assignTaskRequestReviewer } from '../../../../../lib/api/task-requests';
import type { ActorListItem, TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render as renderWithTestingLibrary, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TaskRequestPropertiesSection } from '../TaskRequestPropertiesSection';

const candidates = vi.hoisted(() => ({ scoped: vi.fn(), workspace: [] as ActorListItem[] }));

vi.mock('../../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api')>()),
  resolveActors: vi.fn(),
}));
vi.mock('../../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/actors')>()),
  listTaskAssigneeCandidates: candidates.scoped,
  resolveActors: (...args: Parameters<typeof resolveActors>) => resolveActors(...args),
}));
vi.mock('../../../../../lib/api/task-requests', () => ({ assignTaskRequestReviewer: vi.fn() }));
vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: candidates.workspace }),
}));

const item: TaskRequestDto = {
  id: '10000000-0000-4000-8000-000000000001',
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'REQ-42',
  source_type: 'finding',
  source_id: '40000000-0000-4000-8000-000000000004',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  evidence_summary: '근거',
  requested_outcome: '검토',
  requester_actor_id: '20000000-0000-4000-8000-000000000002',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-10-13T00:00:00.000Z',
  updated_at: '2026-10-13T00:00:00.000Z',
};

function render(element: Parameters<typeof renderWithTestingLibrary>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithTestingLibrary(element, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function renderProperties(current: TaskRequestDto, canAssign?: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props = (request: TaskRequestDto) => (
    <QueryClientProvider client={client}>
      <TaskRequestPropertiesSection
        assign={canAssign ? (actorId, teamId, key) => assignTaskRequestReviewer(request.id, {
          assigned_reviewer_actor_id: actorId, assigned_reviewer_team_id: teamId,
        }, key) : undefined}
        item={request}
        reviewer={undefined}
        names={{ actorsById: {}, managedSystemsById: {} }}
      />
    </QueryClientProvider>
  );
  const view = renderWithTestingLibrary(props(current));
  return { ...view, refetch: (request: TaskRequestDto) => view.rerender(props(request)) };
}

it('offers only Developers the Task Request Managed System can assign as reviewer', async () => {
  const eligible = {
    id: '70000000-0000-4000-8000-000000000007',
    display_name: 'Assignable Developer',
    email: 'eligible@example.test',
    role_level: 'developer' as const,
    actor_type: 'internal_member' as const,
  };
  const ineligible = {
    ...eligible,
    id: '80000000-0000-4000-8000-000000000008',
    display_name: 'Developer without a grant',
    email: 'ineligible@example.test',
  };
  candidates.workspace = [eligible, ineligible];
  candidates.scoped.mockImplementation(async (systemId) =>
    systemId === item.primary_managed_system_id ? [eligible] : [],
  );
  renderProperties(item, true);
  fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
  fireEvent.click(screen.getByRole('combobox', { name: '배정 방식' }));
  fireEvent.click(await screen.findByRole('option', { name: '사용자 지정' }));
  fireEvent.click(await screen.findByRole('combobox', { name: '담당 사용자' }));
  expect(await screen.findByRole('option', { name: eligible.display_name })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: ineligible.display_name })).not.toBeInTheDocument();
});

describe('Task Request responsibility detail', () => {
  it('retains save focus across an updated_at refetch', async () => {
    const view = renderProperties(item, true);
    vi.mocked(assignTaskRequestReviewer).mockImplementation(async () => {
      const updated = { ...item, updated_at: '2026-10-13T01:00:00.000Z' };
      view.refetch(updated);
      return updated;
    });
    fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
    fireEvent.click(screen.getByRole('button', { name: '배정 저장' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '배정 수정' })).toHaveFocus());
    view.refetch({ ...item, updated_at: '2026-10-13T02:00:00.000Z' });
    expect(screen.getByRole('button', { name: '배정 수정' })).toHaveFocus();
  });

  it('shows the team marker for a read-only reviewer', async () => {
    const teamId = '50000000-0000-4000-8000-000000000005';
    vi.mocked(resolveActors).mockResolvedValue({
      actors: [],
      teams: [{ id: teamId, name: '검토팀' }],
    });
    renderProperties({ ...item, assigned_reviewer_team_id: teamId }, false);
    expect(await screen.findByText('팀 · 검토팀')).toBeInTheDocument();
  });
});

it.each([
  ['approved', true, '본인이 승인함'],
  ['converted', true, '본인이 승인함'],
  ['approved', false, '다른 검토자가 승인함'],
  ['pending_review', true, '아직 승인되지 않음'],
] as const)('shows truthful self approval for %s (self=%s)', (status, self, expected) => {
  renderProperties({
    ...item,
    status,
    reviewer_actor_id: self ? item.requester_actor_id : item.id,
  });
  expect(screen.getByText(expected)).toBeInTheDocument();
  expect(screen.queryByText('범위 내 권한 필요')).not.toBeInTheDocument();
});

it('renders undecided body values as muted text without badges', () => {
  renderProperties({ ...item, assigned_reviewer_actor_id: item.requester_actor_id });

  const undecided = screen.getByText('미결정');
  const notApproved = screen.getByText('아직 승인되지 않음');
  expect(undecided).toHaveClass('text-text-muted');
  expect(notApproved).toHaveClass('text-text-muted');
  expect(undecided).not.toHaveClass('rounded', 'border');
  expect(notApproved).not.toHaveClass('rounded', 'border');
});

it('uses the primary field value colour for a recorded self-approval', () => {
  renderProperties({ ...item, status: 'approved', reviewer_actor_id: item.requester_actor_id });
  const value = screen.getByText('본인이 승인함');
  expect(value).not.toHaveClass('text-text-muted');
  expect(value.closest('dd')).toHaveClass('text-text-primary');
});

describe('TaskRequestPropertiesSection decider identity (#4085 row 4)', () => {
  const DECIDER_ID = '60000000-0000-4000-8000-000000000006';
  const BARE_UUID = '99999999-9999-4999-8999-999999999999';
  const decidedItem: TaskRequestDto = { ...item, status: 'approved', reviewer_actor_id: DECIDER_ID };

  it('shows login ID on the second line without exposing the full email', () => {
    render(
      <TaskRequestPropertiesSection assign={undefined}
        item={decidedItem}
        reviewer={{ id: DECIDER_ID, display_name: '김민수', email: 'minsu.kim@example.test' }}
        names={{ actorsById: {}, managedSystemsById: {} }}
      />,
    );
    expect(screen.getByText('김민수')).toBeInTheDocument();
    expect(screen.getByText('minsu.kim')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('minsu.kim@example.test');
  });

  it('omits the second line when the decider name equals the login ID', () => {
    render(
      <TaskRequestPropertiesSection assign={undefined}
        item={decidedItem}
        reviewer={{ id: DECIDER_ID, display_name: 'minsu.kim', email: 'minsu.kim@example.test' }}
        names={{ actorsById: {}, managedSystemsById: {} }}
      />,
    );
    expect(screen.getAllByText('minsu.kim')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('minsu.kim@example.test');
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['own ID', DECIDER_ID],
    ['bare UUID', BARE_UUID],
  ] as const)('draws empty dashed circle with «이름 확인 불가» when decider display_name is %s and no email is available', (_kind, rawName) => {
    const { container } = render(
      <TaskRequestPropertiesSection assign={undefined}
        item={decidedItem}
        reviewer={{ id: DECIDER_ID, display_name: rawName }}
        names={{ actorsById: {}, managedSystemsById: {} }}
      />,
    );
    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
    const dashed = container.querySelector('.border-dashed');
    expect(dashed).not.toBeNull();
    expect(dashed?.textContent).toBe('');
    expect(screen.queryByText('이')).not.toBeInTheDocument();
    expect(container.textContent).not.toContain(BARE_UUID);
  });

  it('draws empty dashed circle with «…» while actors are pending and updates on late response without full email', () => {
    const view = render(
      <TaskRequestPropertiesSection assign={undefined}
        item={decidedItem}
        reviewer={undefined}
        names={{ actorsById: {}, managedSystemsById: {}, actorsPending: true }}
      />,
    );
    expect(screen.getByText('…')).toBeInTheDocument();
    const dashed = view.container.querySelector('.border-dashed');
    expect(dashed).not.toBeNull();
    expect(dashed?.textContent).toBe('');
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    view.rerender(
      <TaskRequestPropertiesSection assign={undefined}
        item={decidedItem}
        reviewer={{ id: DECIDER_ID, display_name: '김민수', email: 'minsu.kim@example.test' }}
        names={{ actorsById: {}, managedSystemsById: {}, actorsPending: false }}
      />,
    );
    expect(screen.getByText('김민수')).toBeInTheDocument();
    expect(screen.getByText('minsu.kim')).toBeInTheDocument();
    expect(view.container.textContent).not.toContain('minsu.kim@example.test');
  });
});

it.each(['name', 'login', 'blank', 'uuid', 'lookingUp', 'failed'] as const)(
  'renders the assigned reviewer in Task Request properties in the %s state',
  state => {
    const { displayName, email, pending, label } = personStates[state];
    render(
      <TaskRequestPropertiesSection assign={undefined}
        item={{ ...item, assigned_reviewer_actor_id: testPersonId }}
        reviewer={undefined}
        names={{
          actorsById: displayName === undefined ? {} : {
            [testPersonId]: { id: testPersonId, display_name: displayName, ...(email ? { email } : {}) },
          },
          managedSystemsById: {},
          actorsPending: pending,
        }}
      />,
    );
    expect(screen.getByText(label)).toBeInTheDocument();
  },
);
