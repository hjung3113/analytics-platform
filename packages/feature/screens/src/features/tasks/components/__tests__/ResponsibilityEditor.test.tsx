import { resolveActors } from '../../../../lib/api';
import { listTaskAssigneeCandidates } from '../../../../lib/api/actors';
import { ApiError } from '../../../../lib/api/types';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResponsibilityEditor } from '../ResponsibilityEditor';

const actorId = '10000000-0000-4000-8000-000000000001';
const teamId = '20000000-0000-4000-8000-000000000002';
const developerId = '30000000-0000-4000-8000-000000000003';
const target = {
  workspaceId: '90000000-0000-4000-8000-000000000009',
  managedSystemId: '40000000-0000-4000-8000-000000000004',
};
const developer = {
  id: developerId,
  display_name: '개발자',
  email: 'dev@example.test',
  role_level: 'developer',
  actor_type: 'internal_member',
} as const;
const toastSuccess = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({ toast: { success: toastSuccess } }));
vi.mock('../../../../lib/api', () => ({
  resolveActors: vi.fn(async () => ({
    actors: [{ id: actorId, display_name: '레거시 운영자', email: 'legacy@example.test' }],
    teams: [{ id: teamId, name: '검토팀' }],
  })),
}));
// The editor imports the module path; forward at call time to the barrel fake above.
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  listTaskAssigneeCandidates: vi.fn(async () => [developer]),
  resolveActors: (...args: Parameters<typeof resolveActors>) => resolveActors(...args),
}));
function renderEditor(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['home-pending-task-requests', actorId], { items: [] });
  client.setQueryData(['home-my-tasks', actorId], { items: [] });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

// Rendered public form: deliberate unassignment and team selection must not infer a member.
describe('ResponsibilityEditor', () => {
  beforeEach(() => {
    toastSuccess.mockReset();
  });

  it.each([
    ['미배정', null, null],
    ['사용자 지정', developerId, null],
    ['팀 지정', null, teamId],
  ] as const)(
    'saves %s as an exclusive source assignment through pickers and refreshes personal queues',
    async (mode, actor, team) => {
      const save = vi.fn(async () => {});
      renderEditor(
        <ResponsibilityEditor
          {...target}
          actorId={null}
          teamId={null}
          canEdit
          label="배정된 검토자"
          teamCandidates={[teamId]}
          onSave={save}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
      fireEvent.click(screen.getByRole('combobox', { name: '배정 방식' }));
      fireEvent.click(await screen.findByRole('option', { name: mode }));
      if (actor) {
        fireEvent.click(await screen.findByRole('combobox', { name: '담당 사용자' }));
        fireEvent.click(await screen.findByRole('option', { name: '개발자' }));
      }
      if (team) {
        fireEvent.click(screen.getByRole('combobox', { name: '팀 선택' }));
        fireEvent.click(await screen.findByRole('option', { name: '검토팀' }));
      }
      fireEvent.click(screen.getByRole('button', { name: '배정 저장' }));
      await waitFor(() => expect(save).toHaveBeenCalledWith(actor, team, expect.any(String)));
      expect(toastSuccess).toHaveBeenCalledWith('배정을 저장했습니다.');
      await screen.findByRole('button', { name: '배정 수정' });
      expect(screen.queryByRole('combobox', { name: '배정 방식' })).not.toBeInTheDocument();
    },
  );

  it('shows an ineligible current Actor in the field and excludes it from the options', async () => {
    renderEditor(
      <ResponsibilityEditor
        {...target}
        actorId={actorId}
        teamId={null}
        canEdit
        label="배정된 검토자"
        onSave={vi.fn(async () => {})}
      />,
    );
    expect(await screen.findByText('레거시 운영자')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '배정 방식' })).toHaveFocus());
    const picker = await screen.findByRole('combobox', { name: '담당 사용자' });
    expect(picker).toHaveTextContent('레거시 운영자 · 지정할 수 없음');
    expect(screen.getByRole('button', { name: '배정 저장' })).toBeDisabled();
    fireEvent.click(picker);
    expect(await screen.findByRole('option', { name: '개발자' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /레거시 운영자/ })).not.toBeInTheDocument();
    // The raw ID input is gone.
    expect(screen.queryByRole('textbox', { name: '사용자 ID' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '팀 ID' })).not.toBeInTheDocument();
  });

  it('cancels on Escape and returns focus to 배정 수정', async () => {
    renderEditor(
      <ResponsibilityEditor
        {...target}
        actorId={null}
        teamId={null}
        canEdit
        label="담당자"
        onSave={vi.fn(async () => {})}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '배정 방식' })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('combobox', { name: '배정 방식' }), { key: 'Escape' });
    await screen.findByRole('button', { name: '배정 수정' });
    expect(screen.getByRole('button', { name: '배정 수정' })).toHaveFocus();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('retains the picked team and explains a rejected save', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ResponsibilityEditor
          {...target}
          actorId={null}
          teamId={null}
          canEdit
          label="담당자"
          teamCandidates={[teamId]}
          onSave={async () => {
            throw new Error('rejected');
          }}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
    fireEvent.click(screen.getByRole('combobox', { name: '배정 방식' }));
    fireEvent.click(await screen.findByRole('option', { name: '팀 지정' }));
    fireEvent.click(screen.getByRole('combobox', { name: '팀 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '검토팀' }));
    fireEvent.click(screen.getByRole('button', { name: '배정 저장' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('combobox', { name: '팀 선택' })).toBeInTheDocument();
  });

  it.each([
    ['담당자', 'assignee_actor_id'],
    ['배정된 검토자', 'assigned_reviewer_actor_id'],
  ])('refreshes %s choices after the selected Developer loses eligibility', async (label, field) => {
    const replacement = { ...developer, id: actorId, display_name: '다른 개발자' };
    vi.mocked(listTaskAssigneeCandidates).mockResolvedValueOnce([developer]).mockResolvedValueOnce([replacement]);
    const save = vi.fn().mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation.failed',
        message: 'invalid responsibility',
        detail: { fields: [{ path: [field], code: 'ineligible_actor' }] },
      }),
    );
    renderEditor(
      <ResponsibilityEditor {...target} actorId={null} teamId={null} canEdit label={label} onSave={save} />,
    );
    openActorMode();
    fireEvent.click(await screen.findByRole('combobox', { name: '담당 사용자' }));
    fireEvent.click(await screen.findByRole('option', { name: developer.display_name }));
    fireEvent.click(screen.getByRole('button', { name: '배정 저장' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(RESPONSIBILITY_COPY.ineligibleForSystem);
    expect(screen.getByRole('button', { name: '배정 저장' })).toBeDisabled();
    fireEvent.click(await screen.findByRole('combobox', { name: '담당 사용자' }));
    expect(screen.queryByRole('option', { name: developer.display_name })).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: replacement.display_name })).toBeInTheDocument();
  });

  it('offers retry after a failed lookup and prevents saving an unchecked Actor', async () => {
    vi.mocked(listTaskAssigneeCandidates).mockRejectedValueOnce(new Error('read failed'));
    renderEditor(
      <ResponsibilityEditor
        {...target}
        actorId={developerId}
        teamId={null}
        canEdit
        label="담당자"
        onSave={vi.fn(async () => {})}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(TASK_REQUEST_COPY.assigneesLoadFailed);
    expect(screen.queryByRole('combobox', { name: '담당 사용자' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '배정 저장' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: TASK_REQUEST_COPY.retry }));
    expect(await screen.findByRole('combobox', { name: '담당 사용자' })).toHaveTextContent(developer.display_name);
    expect(screen.getByRole('button', { name: '배정 저장' })).toBeEnabled();
  });
});

function openActorMode() {
  fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
  fireEvent.click(screen.getByRole('combobox', { name: '배정 방식' }));
  fireEvent.click(screen.getByRole('option', { name: '사용자 지정' }));
}

it.each(['담당자', '배정된 검토자'])('marks a resolved team in %s detail', async (label) => {
  renderEditor(
    <ResponsibilityEditor
      {...target}
      actorId={null}
      teamId={teamId}
      canEdit={false}
      label={label}
      onSave={vi.fn(async () => {})}
    />,
  );
  expect(await screen.findByText('팀 · 검토팀')).toBeInTheDocument();
});

it('explains team mode with no candidates instead of offering an empty picker', async () => {
  renderEditor(
    <ResponsibilityEditor
      {...target}
      actorId={null}
      teamId={null}
      canEdit
      label="담당자"
      onSave={vi.fn(async () => {})}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
  fireEvent.click(screen.getByRole('combobox', { name: '배정 방식' }));
  fireEvent.click(await screen.findByRole('option', { name: '팀 지정' }));
  expect(screen.getByText('선택할 수 있는 팀이 없습니다')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '팀 선택' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '배정 저장' })).toBeDisabled();
});

it('ignores null candidates defensively when opening team mode', async () => {
  renderEditor(
    <ResponsibilityEditor
      {...target}
      actorId={null}
      teamId={teamId}
      canEdit
      label="담당자"
      teamCandidates={[null, teamId] as unknown as readonly string[]}
      onSave={vi.fn(async () => {})}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
  fireEvent.click(screen.getByRole('combobox', { name: '팀 선택' }));
  expect(await screen.findByRole('option', { name: '검토팀' })).toBeInTheDocument();
});

it('returns focus on cancel without saving', async () => {
  const save = vi.fn(async () => {});
  renderEditor(
    <ResponsibilityEditor {...target} actorId={null} teamId={null} canEdit label="담당자" onSave={save} />,
  );
  fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(screen.getByRole('button', { name: '배정 수정' })).toHaveFocus();
  expect(save).not.toHaveBeenCalled();
});

describe('ResponsibilityEditor person label validation', () => {
  const bareUuid = '99999999-9999-4999-8999-999999999999';

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', bareUuid],
  ] as const)(
    'validates read-only actor, ineligible placeholder, and picker option for %s display_name',
    async (_kind, rawName) => {
      vi.mocked(resolveActors).mockResolvedValue({
        actors: [{ id: actorId, display_name: rawName, email: 'fallback.login@example.test' }],
        teams: [],
      });
      vi.mocked(listTaskAssigneeCandidates).mockResolvedValue([
        { ...developer, display_name: rawName, email: '' },
      ]);

      renderEditor(
        <ResponsibilityEditor {...target} actorId={actorId} teamId={null} canEdit label="배정된 검토자" onSave={vi.fn(async () => {})} />,
      );

      expect(await screen.findByText('fallback.login')).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(bareUuid);

      fireEvent.click(screen.getByRole('button', { name: '배정 수정' }));
      const picker = await screen.findByRole('combobox', { name: '담당 사용자' });
      expect(picker).toHaveTextContent('fallback.login · 지정할 수 없음');
      fireEvent.click(picker);
      expect(await screen.findByRole('option', { name: '이름 확인 불가' })).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(bareUuid);
    },
  );

  it('shows «…» while /actors/resolve is pending, updates on late response, and drops stale name on error', async () => {
    let resolveDeferred!: (value: { actors: Array<{ id: string; display_name: string; email: string }>; teams: [] }) => void;
    vi.mocked(resolveActors).mockImplementationOnce(
      () => new Promise((resolve) => { resolveDeferred = resolve; }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const editor = (teams?: readonly string[]) => (
      <QueryClientProvider client={client}>
        <ResponsibilityEditor {...target} {...(teams ? { teamCandidates: teams } : {})} actorId={actorId} teamId={null} canEdit={false} label="배정된 검토자" onSave={vi.fn(async () => {})} />
      </QueryClientProvider>
    );
    const view = render(editor());

    expect(screen.getByText('…')).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    resolveDeferred({
      actors: [{ id: actorId, display_name: '늦게 온 검토자', email: 'late@example.test' }],
      teams: [],
    });
    expect(await screen.findByText('늦게 온 검토자')).toBeInTheDocument();

    vi.mocked(resolveActors).mockRejectedValueOnce(new Error('500'));
    await client.refetchQueries({ queryKey: ['actors-resolve'] });
    expect(await screen.findByText('이름 확인 불가')).toBeInTheDocument();
    expect(screen.queryByText('늦게 온 검토자')).not.toBeInTheDocument();

    // The teams to choose from change: the withdrawn name does not come back while the new set is read.
    vi.mocked(resolveActors).mockImplementationOnce(() => new Promise(() => undefined));
    view.rerender(editor([teamId]));
    expect(await screen.findByText('…')).toBeInTheDocument();
    expect(screen.queryByText('늦게 온 검토자')).not.toBeInTheDocument();
  });
});
