import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../../../lib/api/client';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { adminDetailFixture } from '../../../../test/permission-details';
import { WorkspaceSettingsScreen } from '../../settings/WorkspaceSettingsScreen';
import type { WorkspaceSettings } from '../../settings/use-workspace-settings';
import { PermissionRequestDecisionForm } from '../permission-request-decision-form';

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REQUEST_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeRequest(isRequester: boolean, policy: 'allowed' | 'forbidden') {
  return adminDetailFixture(
    {
      id: REQUEST_ID,
      requester_actor_id: isRequester ? ADMIN_ID : OTHER_ID,
      requested_capability: 'voc.triage',
      requested_managed_system_id: null,
      reason: '긴급 검토가 필요합니다.',
      requested_expiration: null,
      status: 'pending',
      revision: 1,
      created_at: '2026-10-12T00:00:00.000Z',
    },
    isRequester,
    policy,
    { allowed_actions: ['approve', 'reject'] },
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeSettings(overrides: Partial<WorkspaceSettings> = {}): WorkspaceSettings {
  return {
    coverage_thresholds: resolveCoverageThresholds(),
    voc_cluster_suggestions_enabled: false,
    permission_self_approval: 'allowed',
    survey_anonymity_threshold: 5,
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function meResponse() {
  return jsonResponse({
    workspace_id: 'ws-1',
    actor: {
      id: ADMIN_ID,
      external_id: 'admin-1',
      display_name: 'Admin One',
      email: 'admin@example.test',
      role_level: 'admin',
    },
  });
}

afterEach(() => {
  cleanup();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

describe('PermissionRequestDecisionForm self-approval policy gate (C11, #4989)', () => {
  it('does not re-enable self-approval while the post-save settings reset GET is held (C11)', async () => {
    const initial = makeSettings({ permission_self_approval: 'allowed' });
    const afterSave = makeSettings({ permission_self_approval: 'forbidden' });
    const pendingPatch = createDeferred<Response>();
    const postSaveGet = createDeferred<Response>();
    let settingsMode: 'initial' | 'forbidden' | 'hold' = 'initial';
    let heldGetCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') return pendingPatch.promise;
          if (settingsMode === 'hold') {
            heldGetCount += 1;
            return postSaveGet.promise;
          }
          return jsonResponse(settingsMode === 'forbidden' ? afterSave : initial);
        }
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const settingsView = render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(0),
    );
    const selfApprovalEdit = screen.getAllByRole('button', { name: '편집' })[0];
    if (!selfApprovalEdit) throw new Error('Self-approval edit button missing');
    fireEvent.click(selfApprovalEdit);
    fireEvent.click(screen.getByRole('combobox', { name: '직접 승인' }));
    fireEvent.click(screen.getByRole('option', { name: '금지' }));
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    // Before PATCH answers, open the admin's own pending request whose detail still reports allowed.
    settingsView.unmount();
    const ownRequest = makeRequest(true, 'allowed');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm
          request={ownRequest}
          actorName="Admin One"
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByRole('radio', { name: '승인' })).toBeEnabled());
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: '운영 정책 §4.3 긴급 승인 근거' },
    });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '같은 범위 검토자 전원 부재로 긴급 승인 필요' },
    });

    const submit = screen.getByTestId('permission-decision-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    // Settings GET sees forbidden after commit -> submit disables.
    settingsMode = 'forbidden';
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['workspace-settings'] });
    });
    await waitFor(() => expect(submit).toBeDisabled());

    // PATCH resolves and triggers resetQueries; hold the follow-up GET.
    settingsMode = 'hold';
    await act(async () => {
      pendingPatch.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    await waitFor(() => expect(heldGetCount).toBe(1));

    // Must remain disabled while the reset settings GET is in flight.
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(/직접 승인 정책을 확인하는 중입니다\./);

    // Release the follow-up GET with forbidden -> stays disabled.
    await act(async () => {
      postSaveGet.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        /운영 정책에서 직접 승인을 금지합니다\. 다른 관리자가 이 요청을 승인해야 합니다\./,
      ),
    );
    expect(submit).toBeDisabled();
  });

  it('shows reason and retry when settings read fails for own request, and enables after retry succeeds', async () => {
    let settingsResponse: () => Response = () =>
      jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return settingsResponse();
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const ownRequest = makeRequest(true, 'allowed');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm
          request={ownRequest}
          actorName="Admin One"
        />
      </QueryClientProvider>,
    );

    const approveToggle = screen.getByRole('radio', { name: '승인' });
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(approveToggle).toBeDisabled();

    settingsResponse = () => jsonResponse(makeSettings({ permission_self_approval: 'allowed' }));
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(approveToggle).toBeEnabled());
  });

  it('keeps a selected request that already forbids self-approval forbidden even while settings are unknown', async () => {
    const pendingSettings = createDeferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return pendingSettings.promise;
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const ownRequest = makeRequest(true, 'forbidden');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm
          request={ownRequest}
          actorName="Admin One"
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole('radio', { name: '승인' })).toBeDisabled();
    expect(
      screen.getByText('운영 정책에서 직접 승인을 금지합니다. 다른 관리자가 이 요청을 승인해야 합니다.'),
    ).toBeInTheDocument();
  });

  it('does not block approving another person request while workspace settings are pending or failed', async () => {
    const pendingSettings = createDeferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return pendingSettings.promise;
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const otherRequest = makeRequest(false, 'forbidden');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm
          request={otherRequest}
          actorName="Other User"
        />
      </QueryClientProvider>,
    );

    const approveToggle = screen.getByRole('radio', { name: '승인' });
    expect(approveToggle).toBeEnabled();
    fireEvent.click(approveToggle);
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();

    // Even if settings read fails later, another person's request stays enabled.
    await act(async () => {
      pendingSettings.resolve(jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500));
      await Promise.resolve();
    });
    expect(approveToggle).toBeEnabled();
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();
  });

  it('keeps self-approval disabled while Retry is held after a failed background settings read, and offers Retry when cached forbidden fails (C12)', async () => {
    const heldRetry = createDeferred<Response>();
    let settingsMode: 'allowed' | 'error' | 'hold' = 'allowed';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (settingsMode === 'allowed') {
            return jsonResponse(makeSettings({ permission_self_approval: 'allowed' }));
          }
          if (settingsMode === 'error') {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          return heldRetry.promise;
        }
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const ownRequest = makeRequest(true, 'allowed');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm
          request={ownRequest}
          actorName="Admin One"
        />
      </QueryClientProvider>,
    );

    const approveToggle = screen.getByRole('radio', { name: '승인' });
    await waitFor(() => expect(approveToggle).toBeEnabled());
    fireEvent.click(approveToggle);
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: '운영 정책 §4.3 긴급 승인 근거' },
    });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '같은 범위 검토자 전원 부재로 긴급 승인 필요' },
    });
    const submit = screen.getByTestId('permission-decision-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    // Background settings refetch fails with 500 while cache still holds 'allowed'.
    settingsMode = 'error';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-settings'] });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument());
    expect(submit).toBeDisabled();

    // Press Retry and hold the next GET -> must stay disabled, never temporarily re-enabled.
    settingsMode = 'hold';
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(/직접 승인 정책을 확인하는 중입니다\./),
    );
    expect(submit).toBeDisabled();

    // Release Retry with 'forbidden' -> stays disabled with forbidden description.
    await act(async () => {
      heldRetry.resolve(jsonResponse(makeSettings({ permission_self_approval: 'forbidden' })));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        /운영 정책에서 직접 승인을 금지합니다\. 다른 관리자가 이 요청을 승인해야 합니다\./,
      ),
    );
    expect(submit).toBeDisabled();

    // Background refetch fails while cache holds 'forbidden' -> offers Retry instead of hiding it.
    settingsMode = 'error';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-settings'] });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument());
    expect(submit).toBeDisabled();

    // Retry succeeds with 'allowed' -> enables self-approval.
    settingsMode = 'allowed';
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('uses secondary text colour while checking policy and keeps danger colour for refusal and failure (#5040)', async () => {
    const heldInitial = createDeferred<Response>();
    const heldReread = createDeferred<Response>();
    let settingsMode: 'hold-initial' | 'error' | 'forbidden' | 'allowed' | 'hold-reread' =
      'hold-initial';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (settingsMode === 'hold-initial') return heldInitial.promise;
          if (settingsMode === 'error') {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          if (settingsMode === 'forbidden') {
            return jsonResponse(makeSettings({ permission_self_approval: 'forbidden' }));
          }
          if (settingsMode === 'allowed') {
            return jsonResponse(makeSettings({ permission_self_approval: 'allowed' }));
          }
          return heldReread.promise;
        }
        if (url.includes('/me')) return meResponse();
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const ownRequest = makeRequest(true, 'allowed');
    render(
      <QueryClientProvider client={client}>
        <PermissionRequestDecisionForm request={ownRequest} actorName="Admin One" />
      </QueryClientProvider>,
    );

    // 1. Checking (policy_pending): secondary text colour, not danger colour.
    const checkingText = screen.getByText('직접 승인 정책을 확인하는 중입니다.');
    expect(checkingText).toHaveClass('text-text-secondary');
    expect(checkingText).not.toHaveClass('text-text-danger-label');

    // 2. Failure (policy_failed): danger colour on the alert container.
    await act(async () => {
      heldInitial.resolve(jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500));
      await Promise.resolve();
    });
    const failureAlert = await screen.findByRole('alert');
    expect(failureAlert).toHaveTextContent(
      '직접 승인 정책을 확인할 수 없어 본인 요청을 승인할 수 없습니다.',
    );
    expect(failureAlert).toHaveClass('text-text-danger-label');
    expect(failureAlert).not.toHaveClass('text-text-secondary');

    // 3. Refusal (forbidden): danger colour.
    settingsMode = 'forbidden';
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    const refusalText = await screen.findByText(
      '운영 정책에서 직접 승인을 금지합니다. 다른 관리자가 이 요청을 승인해야 합니다.',
    );
    expect(refusalText).toHaveClass('text-text-danger-label');
    expect(refusalText).not.toHaveClass('text-text-secondary');

    // 4. Checking inside self-approval capture section after picking Approve -> secondary colour.
    settingsMode = 'allowed';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-settings'] });
    });
    const approveToggle = screen.getByRole('radio', { name: '승인' });
    await waitFor(() => expect(approveToggle).toBeEnabled());
    fireEvent.click(approveToggle);
    expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument();

    settingsMode = 'hold-reread';
    act(() => {
      void client.resetQueries({ queryKey: ['workspace-settings'] });
    });
    await waitFor(() =>
      expect(screen.getAllByText('직접 승인 정책을 확인하는 중입니다.').length).toBeGreaterThanOrEqual(2),
    );
    const checkingNodes = screen
      .getAllByText('직접 승인 정책을 확인하는 중입니다.')
      .filter((node) => node.tagName === 'P');
    expect(checkingNodes.length).toBeGreaterThanOrEqual(2);
    for (const node of checkingNodes) {
      expect(node).toHaveClass('text-text-secondary');
      expect(node).not.toHaveClass('text-text-danger-label');
    }

    await act(async () => {
      heldReread.resolve(jsonResponse(makeSettings({ permission_self_approval: 'allowed' })));
      await Promise.resolve();
    });
  });
});
