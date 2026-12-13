import { GENERIC_ERROR_MESSAGE } from '../../../../lib/api/errorMapper';
import { fieldRows, pairRow, wideRow } from '../../../../test/field-rows';
import { createMilestone, getMilestone, updateMilestone } from '../../../../lib/api/milestones';
import { listTasks } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { registerDefaultHost } from '../../../../lib/host/host-seam';
import {
  MilestoneCreatePanel,
  MilestoneDetailPanel,
} from '../../../../test/host-adapters/features/tasks/components/MilestoneDetailPanel';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api/milestones', () => ({
  createMilestone: vi.fn(),
  getMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));

vi.mock('../../../../lib/api/tasks', () => ({ listTasks: vi.fn() }));

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigateMock }));

const MANAGED_SYSTEM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const MILESTONE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021';
const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002';
const WORKSPACE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001';

const milestone: MilestoneDetailDto = {
  id: MILESTONE_ID,
  workspace_id: WORKSPACE_ID,
  display_id: 'MLS-1021',
  primary_managed_system_id: MANAGED_SYSTEM_ID,
  title: 'SSO Stabilization',
  why: 'SSO 세션 만료 후 재인증 흐름이 없습니다.',
  status: 'in_progress',
  owner_actor_id: ACTOR_ID,
  analytics_area_id: null,
  start_date: '2026-05-10',
  target_date: '2026-06-15',
  created_by: ACTOR_ID,
  created_at: '2026-07-21T01:00:00.000Z',
  updated_at: '2026-07-21T08:30:00.000Z',
  progress: { released_done: 0, in_flight: 0, queued: 0, total: 0, percent: 0 },
  source_finding: null,
};

function renderCreatePanel(options?: { strictMode: boolean }): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const panel = (
    <QueryClientProvider client={queryClient}>
      <MilestoneCreatePanel
        managedSystems={[{ id: MANAGED_SYSTEM_ID, name: 'Power BI' }]}
        analyticsAreas={[]}
        actors={[]}
        defaultManagedSystemId={MANAGED_SYSTEM_ID}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    </QueryClientProvider>
  );
  render(options?.strictMode ? <StrictMode>{panel}</StrictMode> : panel);
}

function renderDetailPanel(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MilestoneDetailPanel
        milestoneId={MILESTONE_ID}
        onClose={() => {}}
        actorNamesById={new Map([[ACTOR_ID, '박서연']])}
        managedSystemNamesById={new Map([[MANAGED_SYSTEM_ID, 'Power BI']])}
        analyticsAreaNamesById={new Map()}
      />
    </QueryClientProvider>,
  );
}

function fillRequiredCreateFields(): void {
  fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
    target: { value: 'Milestone 생성' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: '이 마일스톤의 목적' }), {
    target: { value: 'A reason for this milestone' },
  });
  fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-05-10' } });
  fireEvent.change(screen.getByLabelText('목표일'), { target: { value: '2026-06-15' } });
}

beforeEach(() => {
  vi.mocked(createMilestone).mockReset();
  vi.mocked(getMilestone).mockReset().mockResolvedValue(milestone);
  vi.mocked(updateMilestone).mockReset();
  vi.mocked(listTasks).mockReset().mockResolvedValue({ items: [] });
});

// The detail content renders at the slot provider, outside the route's seam: it navigates through the default host,
// which these router-less tests route to `navigateMock` as the call objects the route wrote.
beforeAll(async () => {
  const { tanstackHost } = await import('../../../../test/host-adapters/lib/host/tanstack-host');
  registerDefaultHost({
    ...tanstackHost,
    useNavigate: () => (to, options) => {
      const location = new URL(to, 'http://platform.local');
      navigateMock({
        to: location.pathname,
        search: Object.fromEntries(location.searchParams),
        ...(options?.replace === true ? { replace: true } : {}),
      });
    },
  });
});

describe('Milestone mutation error copy', () => {
  const rawError = 'private backend exception detail';

  it.each(['create', 'title', 'status'] as const)(
    'shows the catalog message after a failed %s mutation',
    async (mutation) => {
      const user = userEvent.setup();

      if (mutation === 'create') {
        vi.mocked(createMilestone).mockRejectedValue(new Error(rawError));
        renderCreatePanel();
        fillRequiredCreateFields();
        await user.click(screen.getByRole('button', { name: '생성' }));
      } else {
        vi.mocked(updateMilestone).mockRejectedValue(new Error(rawError));
        renderDetailPanel();
        await screen.findByRole('heading', { name: 'SSO Stabilization' });

        if (mutation === 'title') {
          await user.click(screen.getByRole('button', { name: '제목 편집' }));
          fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
            target: { value: 'SSO Stabilization v2' },
          });
          await user.click(screen.getByRole('button', { name: '저장' }));
        } else {
          fireEvent.click(screen.getByRole('combobox', { name: '상태' }));
          fireEvent.click(await screen.findByRole('option', { name: '릴리스됨' }));
        }
      }

      expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeInTheDocument();
      expect(screen.queryByText(rawError)).not.toBeInTheDocument();
    },
  );
});

describe('Milestone detail field layout', () => {
  it('pairs the properties like the other detail panels (#4085)', async () => {
    renderDetailPanel();
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    expect(fieldRows(document.body)).toEqual(['상태', '담당자', '시작일', '목표일', '생성일'].map(pairRow));
  });
});

describe('Milestone create field layout and server validation', () => {
  it('gives the title and purpose a whole line and pairs the rest in reading order (#4085)', () => {
    renderCreatePanel();

    expect(fieldRows(document.body)).toEqual([
      wideRow('제목· 필수'),
      wideRow('이 마일스톤의 목적· 필수'),
      pairRow('시스템· 필수'),
      pairRow('분석 영역'),
      pairRow('시작일· 필수'),
      pairRow('목표일· 필수'),
      pairRow('담당자'),
    ]);
  });

  it('gives every control the same bounded column', () => {
    renderCreatePanel();

    for (const label of ['제목', '이 마일스톤의 목적', '시스템', '분석 영역', '담당자', '시작일', '목표일']) {
      const input = screen.getByLabelText(label);
      const row = input.closest('.px-4.py-2');
      const field = input.closest('.gap-1\\.5');
      const frame = label === '시작일' || label === '목표일' ? input.parentElement : input;
      expect(row).toHaveClass('grid', 'grid-cols-[minmax(0,1fr)_minmax(0,14rem)]');
      expect(field).toHaveClass('grid-cols-1');
      expect(frame).toHaveClass('w-full');
    }
  });

  it.each([
    { path: 'start_date', code: 'custom', label: '시작일', message: '올바른 날짜를 입력해 주세요.' },
    { path: 'target_date', code: 'custom', label: '목표일', message: '올바른 날짜를 입력해 주세요.' },
    { path: 'title', code: 'too_small', label: '제목', message: '제목을 입력해 주세요.' },
    { path: 'why', code: 'too_small', label: '이 마일스톤의 목적', message: '사유를 입력해 주세요.' },
    { path: 'primary_managed_system_id', code: 'invalid_format', label: '시스템', message: '입력값이 올바르지 않습니다.' },
    { path: 'analytics_area_id', code: 'out_of_scope', label: '분석 영역', message: '선택한 시스템의 분석 영역을 선택해 주세요.' },
    { path: 'analytics_area_id', code: 'parent_archived', label: '분석 영역', message: '선택한 분석 영역이 보관되었습니다. 다른 분석 영역을 선택하거나 비워 두세요.' },
    { path: 'owner_actor_id', code: 'out_of_scope', label: '담당자', message: '선택한 시스템의 마일스톤을 맡을 수 있는 담당자를 선택해 주세요.' },
  ])('links the server rejection for $path to $label and focuses it in Strict Mode', async ({ path, code, label, message }) => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new ApiError(422, {
      code: 'validation.failed',
      message: 'private backend exception detail',
      detail: { fields: [{ path: [path], code }] },
    }));
    renderCreatePanel({ strictMode: true });
    fillRequiredCreateFields();
    if (path === 'start_date') {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '0000-01-01' } });
    }

    const submit = screen.getByRole('button', { name: '생성' });
    await user.click(submit);

    if (path === 'start_date') {
      await waitFor(() => expect(createMilestone).toHaveBeenCalledWith(
        expect.objectContaining({ start_date: '0000-01-01' }),
        expect.any(String),
      ));
    }
    const input = screen.getByLabelText(label);
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });
    const inline = screen.getByText(message);
    expect(input).toHaveAccessibleDescription(message);
    await waitFor(() => expect(input).toHaveFocus());
    expect(input.closest('.px-4.py-2')).toContainElement(inline);
    expect(submit.closest('.border-t.px-4.py-3')).not.toContainElement(inline);
    expect(screen.queryByText('private backend exception detail')).not.toBeInTheDocument();
    if (path === 'start_date' || path === 'target_date') {
      expect(input.parentElement).toHaveClass('border-accent-danger');
    }
  });

  it('clears a refused date error when the date is edited without a valid value, and keeps the format guidance', async () => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new ApiError(422, {
      code: 'validation.failed',
      message: 'private backend exception detail',
      detail: { fields: [{ path: ['start_date'], code: 'custom' }] },
    }));
    renderCreatePanel({ strictMode: true });
    fillRequiredCreateFields();
    const start = screen.getByLabelText('시작일');
    fireEvent.change(start, { target: { value: '0000-01-01' } });
    await user.click(screen.getByRole('button', { name: '생성' }));
    await waitFor(() => expect(start).toHaveAccessibleDescription('올바른 날짜를 입력해 주세요.'));

    // One character deleted: the draft is no longer parseable, so `onChange` never fires; the stale server error must still go.
    fireEvent.input(start, { target: { value: '0000-01-0' } });
    await waitFor(() => expect(start).not.toHaveAccessibleDescription('올바른 날짜를 입력해 주세요.'));
    fireEvent.blur(start);
    await waitFor(() => expect(start).toHaveAccessibleDescription(/YYYY-MM-DD/));
  });

  it('focuses the first rejected field in form order', async () => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new ApiError(422, {
      code: 'validation.failed',
      message: 'invalid request body',
      detail: {
        fields: [
          { path: ['target_date'], code: 'custom' },
          { path: ['title'], code: 'too_small' },
        ],
      },
    }));
    renderCreatePanel({ strictMode: true });
    fillRequiredCreateFields();

    await user.click(screen.getByRole('button', { name: '생성' }));

    const title = screen.getByLabelText('제목');
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAccessibleDescription('제목을 입력해 주세요.');
    expect(screen.getByLabelText('목표일')).toHaveAccessibleDescription('올바른 날짜를 입력해 주세요.');
  });

  it('focuses a rejected date before the rejected owner that follows it (#4085)', async () => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new ApiError(422, {
      code: 'validation.failed',
      message: 'invalid request body',
      detail: {
        fields: [
          { path: ['owner_actor_id'], code: 'out_of_scope' },
          { path: ['target_date'], code: 'custom' },
        ],
      },
    }));
    renderCreatePanel({ strictMode: true });
    fillRequiredCreateFields();

    await user.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(screen.getByLabelText('목표일')).toHaveFocus());
  });

  it('keeps a fieldless 422 in the action row in Strict Mode', async () => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new ApiError(422, {
      code: 'validation.failed',
      message: 'private backend exception detail',
    }));
    renderCreatePanel({ strictMode: true });
    fillRequiredCreateFields();

    const submit = screen.getByRole('button', { name: '생성' });
    await user.click(submit);

    const message = await screen.findByText('입력값이 올바르지 않습니다.', {}, { timeout: 2000 });
    expect(submit.closest('.border-t.px-4.py-3')).toContainElement(message);
    expect(screen.getByLabelText('시작일')).not.toHaveAttribute('aria-invalid');
  });
});

describe('Milestone create idempotency', () => {
  it('keeps submit enabled for invalid input, shows field errors and focuses the first invalid field', async () => {
    const user = userEvent.setup();
    renderCreatePanel();

    const submit = screen.getByRole('button', { name: '생성' });
    const title = screen.getByRole('textbox', { name: '제목' });
    expect(submit).toBeEnabled();
    expect(title).not.toHaveAttribute('aria-invalid');

    await user.click(submit);

    expect(screen.getByText('제목을 입력해 주세요.', { selector: 'p' })).toBeVisible();
    expect(screen.queryByText('제목, 사유, 시스템, 시작일, 목표일을 입력해 주세요.')).toBeNull();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title).toHaveFocus();
    expect(createMilestone).not.toHaveBeenCalled();

    expect(screen.getByText('사유를 입력해 주세요.')).toBeVisible();
    expect(screen.getByText('시작일을 선택해 주세요.')).toBeVisible();
    expect(screen.getByText('목표일을 선택해 주세요.')).toBeVisible();
    await user.type(title, 'Milestone');
    expect(title).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('textbox', { name: '이 마일스톤의 목적' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('시작일')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('목표일')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('사유를 입력해 주세요.', { selector: 'p' })).toBeVisible();
    expect(screen.getByText('시작일을 선택해 주세요.')).toBeVisible();
    expect(screen.getByText('목표일을 선택해 주세요.')).toBeVisible();
  });

  it('renders required markers beside the Milestone labels without hidden FormField markers', () => {
    renderCreatePanel();

    const marks = screen.getAllByText('· 필수');
    expect(marks).toHaveLength(5);
    expect(marks.every((mark) => mark.closest('label') === null)).toBe(true);
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveAttribute('aria-required', 'true');
  });

  it('reuses the original key when the payload is edited and reverted before retry', async () => {
    const user = userEvent.setup();
    vi.mocked(createMilestone).mockRejectedValue(new Error('temporary failure'));
    renderCreatePanel();
    fillRequiredCreateFields();

    await user.click(screen.getByRole('button', { name: '생성' }));
    await screen.findByText(GENERIC_ERROR_MESSAGE);
    const firstKey = vi.mocked(createMilestone).mock.calls[0]?.[1];
    if (firstKey === undefined) throw new Error('first create idempotency key missing');

    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'Changed milestone' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'Milestone 생성' },
    });
    await user.click(screen.getByRole('button', { name: '생성' }));
    await screen.findByText(GENERIC_ERROR_MESSAGE);
    const retryKey = vi.mocked(createMilestone).mock.calls[1]?.[1];
    expect(retryKey).toBe(firstKey);
  });
});

it('announces a create failure beside the submit control', async () => {
  vi.mocked(createMilestone).mockRejectedValue(new Error('temporary failure'));
  renderCreatePanel();
  fillRequiredCreateFields();
  await userEvent.click(screen.getByRole('button', { name: '생성' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(GENERIC_ERROR_MESSAGE);
});

it('replaces a create failure with the invalid field on retry', async () => {
  vi.mocked(createMilestone).mockRejectedValue(new Error('temporary failure'));
  renderCreatePanel();
  fillRequiredCreateFields();
  const submit = screen.getByRole('button', { name: '생성' });
  await userEvent.click(submit);
  expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeVisible();
  const title = screen.getByRole('textbox', { name: '제목' });
  await userEvent.clear(title);
  await userEvent.click(submit);
  expect(screen.queryByText(GENERIC_ERROR_MESSAGE)).toBeNull();
  expect(title).toHaveFocus();
  expect(createMilestone).toHaveBeenCalledTimes(1);
});
