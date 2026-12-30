import { ApiError } from '../../../../../lib/api/types';
import { TASK_REQUEST_COPY } from '../../../../../lib/copy/task-requests';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import type { TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskRequestDecisionDialog } from '../TaskRequestDecisionDialog';
import { useTaskRequestDecision } from '../useTaskRequestDecision';

const api = vi.hoisted(() => ({
  approveTaskRequest: vi.fn(),
  rejectTaskRequest: vi.fn(),
  requestMoreEvidenceForTaskRequest: vi.fn(),
}));

vi.mock('../../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/task-requests')>()),
  approveTaskRequest: (...args: unknown[]) => api.approveTaskRequest(...args),
  rejectTaskRequest: (...args: unknown[]) => api.rejectTaskRequest(...args),
  requestMoreEvidenceForTaskRequest: (...args: unknown[]) =>
    api.requestMoreEvidenceForTaskRequest(...args),
}));

const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const request = {
  id: requestId,
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-1003',
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: 'Evidence summary',
  requested_outcome: 'Review the candidate task',
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: undefined,
} as TaskRequestDto;

it('keeps reject enabled without an opening error and shows and focuses the required reason on submit', async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn();
  render(
    <TaskRequestDecisionDialog
      dialog={{ requestId, action: 'reject', value: '', error: null }}
      request={request}
      isSelfApproval={false}
      isSubmitting={false}
      onChange={vi.fn()}
      onClose={vi.fn()}
      onSubmit={onSubmit}
    />,
  );

  const reason = screen.getByRole('textbox', { name: '반려 사유' });
  const submit = screen.getByRole('button', { name: '반려' });
  expect(submit).toBeEnabled();
  expect(reason).not.toHaveAttribute('aria-invalid');
  expect(screen.queryByText('반려 사유를 입력해 주세요.')).toBeNull();

  await user.click(submit);

  expect(screen.getByText('반려 사유를 입력해 주세요.')).toBeVisible();
  expect(reason).toHaveAttribute('aria-invalid', 'true');
  expect(reason).toHaveFocus();
  expect(onSubmit).not.toHaveBeenCalled();
});

function DecisionHarness({ item }: { item: TaskRequestDto }) {
  const decision = useTaskRequestDecision({
    readReady: true,
     item,
    currentActorId: '60000000-0000-0000-0000-000000000006',
    currentRole: 'admin',
  });
  return (
    <>
      <button type="button" onClick={decision.approve}>
        open-approve
      </button>
      <button type="button" onClick={decision.reject}>
        open-reject
      </button>
      <button type="button" onClick={decision.requestEvidence}>
        open-evidence
      </button>
      <TaskRequestDecisionDialog
        dialog={decision.dialog}
        request={item}
        isSelfApproval={decision.isSelfApproval}
        isSubmitting={decision.isSubmitting}
        onChange={decision.changeValue}
        onClose={decision.close}
        onSubmit={decision.submitDecision}
      />
    </>
  );
}

const hostSeam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notify: () => '',
  dismiss: vi.fn(),
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
};

describe('TaskRequestDecisionDialog 422 status invalid_transition refusal', () => {
  beforeEach(() => {
    api.approveTaskRequest.mockReset();
    api.rejectTaskRequest.mockReset();
    api.requestMoreEvidenceForTaskRequest.mockReset();
  });

  it.each([
    ['approve', 'open-approve', '승인 사유', '승인', () => api.approveTaskRequest],
    ['reject', 'open-reject', '반려 사유', '반려', () => api.rejectTaskRequest],
    ['request-more-evidence', 'open-evidence', '근거 메모', '요청', () => api.requestMoreEvidenceForTaskRequest],
  ] as const)(
    'disables submit, keeps reason, blocks click/Enter/Ctrl+Enter, and moves focus off disabled submit to cancel (%s)',
    async (_action, openButton, fieldLabel, submitLabel, getMock) => {
      const user = userEvent.setup();
      const mock = getMock();
      mock.mockRejectedValue(
        new ApiError(422, {
          code: 'validation.failed',
          message: 'invalid task request status transition',
          detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
        }),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <HostSeamProvider value={hostSeam}>
          <QueryClientProvider client={queryClient}>
            <DecisionHarness item={request} />
          </QueryClientProvider>
        </HostSeamProvider>,
      );

      await user.click(screen.getByRole('button', { name: openButton }));
      const reason = screen.getByRole('textbox', { name: fieldLabel });
      await user.type(reason, '작성한 결정 사유');
      const submit = screen.getByRole('button', { name: submitLabel });
      await user.click(submit);

      await waitFor(() => expect(submit).toBeDisabled());
      expect(reason).toHaveValue('작성한 결정 사유');
      expect(reason).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('alert')).toHaveTextContent(TASK_REQUEST_COPY.decisionAlreadyHandled);

      // Focus must not be lost to document.body when submit becomes disabled.
      const cancel = screen.getByTestId('task-request-decision-cancel');
      expect(document.activeElement).not.toBe(document.body);
      expect(cancel).toHaveFocus();

      // Second submit via click, Ctrl+Enter, and form submit/Enter sends nothing.
      await user.click(submit);
      reason.focus();
      await user.keyboard('{Control>}{Enter}{/Control}');
      fireEvent.submit(reason.closest('form') as HTMLFormElement);
      expect(mock).toHaveBeenCalledTimes(1);

      // Typing in the field keeps submit disabled and message shown.
      await user.type(reason, ' 추가');
      expect(submit).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent(TASK_REQUEST_COPY.decisionAlreadyHandled);
    },
  );

  it.each([
    ['moves focus to cancel', false],
    ['leaves focus where the person moved it', true],
  ] as const)('%s when a decision sent with Ctrl+Enter from the reason field is refused for its status', async (_name, moved) => {
    const user = userEvent.setup();
    let refuse = () => {};
    api.rejectTaskRequest.mockReturnValue(new Promise((_resolve, reject) => {
      refuse = () => reject(new ApiError(422, {
        code: 'validation.failed',
        message: 'invalid task request status transition',
        detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
      }));
    }));
    render(
      <HostSeamProvider value={hostSeam}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <DecisionHarness item={request} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'open-reject' }));
    const reason = screen.getByRole('textbox', { name: '반려 사유' });
    await user.type(reason, '작성한 결정 사유');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(reason).toBeDisabled());
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
    const close = screen.getByRole('button', { name: '닫기' });
    if (moved) close.focus();
    refuse();
    await waitFor(() => expect(reason).toBeEnabled());
    expect(screen.getByRole('button', { name: '반려' })).toBeDisabled();
    await waitFor(() => expect(moved ? close : screen.getByTestId('task-request-decision-cancel')).toHaveFocus());
  });

  it('focuses the reason field and allows retry on a non-status 422 validation error', async () => {
    const user = userEvent.setup();
    api.rejectTaskRequest
      .mockRejectedValueOnce(
        new ApiError(422, {
          code: 'validation.failed',
          message: 'too short',
          detail: { fields: [{ path: ['reason'], code: 'too_small' }] },
        }),
      )
      .mockResolvedValue({ ...request, status: 'rejected' });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <HostSeamProvider value={hostSeam}>
        <QueryClientProvider client={queryClient}>
          <DecisionHarness item={request} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'open-reject' }));
    const reason = screen.getByRole('textbox', { name: '반려 사유' });
    await user.type(reason, '짧은 사유');
    const submit = screen.getByRole('button', { name: '반려' });
    await user.click(submit);

    await waitFor(() => expect(reason).toHaveAttribute('aria-invalid', 'true'));
    expect(reason).toHaveFocus();
    expect(submit).toBeEnabled();

    await user.type(reason, ' 보완');
    await user.click(submit);
    await waitFor(() => expect(api.rejectTaskRequest).toHaveBeenCalledTimes(2));
  });
});
