import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../../../lib/api/client';
import { ME_QUERY_KEY } from '../../../../lib/api/me';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { WorkspaceSettingsScreen } from '../../settings/WorkspaceSettingsScreen';
import type { WorkspaceSettings } from '../../settings/use-workspace-settings';
import { PermissionGrantActionForm } from '../permission-grant-action-form';

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DENY_ID = '99999999-2222-4222-8222-222222222222';
const VOC_TASK_EDIT_INDEX = 2;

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
    permission_self_approval: 'forbidden',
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

afterEach(() => {
  cleanup();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

describe('PermissionGrantActionForm self-deny policy gate (C8, #4989)', () => {
  it('keeps self-deny lift disabled while the post-save settings GET is held or failed', async () => {
    const initial = makeSettings({ permission_self_approval: 'forbidden' });
    const afterSave = makeSettings({
      permission_self_approval: 'forbidden',
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    const postSaveGet = createDeferred<Response>();
    let holdPostSaveGet = false;
    let postSaveGets = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') return pendingPatch.promise;
          if (holdPostSaveGet) {
            postSaveGets += 1;
            return postSaveGet.promise;
          }
          return jsonResponse(initial);
        }
        if (url.includes('/me')) {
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
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    const vocTaskEdit = screen.getAllByRole('button', { name: '편집' })[VOC_TASK_EDIT_INDEX];
    if (!vocTaskEdit) throw new Error('VOC task edit button missing');
    fireEvent.click(vocTaskEdit);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    // Navigate away from settings to the Admin's own deny action form before PATCH answers.
    settingsView.unmount();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('permission-grants-submit')).toBeDisabled());
    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });

    const submit = screen.getByTestId('permission-grants-submit');
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        '관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.',
      ),
    );
    expect(submit).toBeDisabled();

    // Release PATCH while the next settings GET is held -> cache resets, policy is unknown/pending.
    holdPostSaveGet = true;
    await act(async () => {
      pendingPatch.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    await waitFor(() => expect(postSaveGets).toBe(1));

    // Must remain disabled while the shared policy read is pending.
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription('직접 승인 정책을 확인하는 중입니다.');

    // Release the next GET with forbidden -> stays disabled with the forbidden reason.
    await act(async () => {
      postSaveGet.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        '관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.',
      ),
    );
    expect(submit).toBeDisabled();
  });

  it('keeps self-deny lift disabled when the settings policy read fails, and enables when allowed', async () => {
    let settingsResponse: () => Response = () =>
      jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return settingsResponse();
        if (url.includes('/me')) {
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');

    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        '직접 승인 정책을 확인할 수 없어 본인 차단을 해제할 수 없습니다.',
      ),
    );
    expect(submit).toBeDisabled();

    // Once policy read succeeds with 'allowed', self-deny lift becomes enabled.
    settingsResponse = () => jsonResponse(makeSettings({ permission_self_approval: 'allowed' }));
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('keeps deny lift disabled while /me is held even when settings already forbid self-approval (C8)', async () => {
    const pendingMe = createDeferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          return jsonResponse(makeSettings({ permission_self_approval: 'forbidden' }));
        }
        if (url.includes('/me')) return pendingMe.promise;
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');

    // While /me is pending, the target cannot be told apart from the signed-in person.
    expect(submit).toBeDisabled();

    // Once /me resolves as the same Admin, the forbidden policy keeps it disabled.
    await act(async () => {
      pendingMe.resolve(
        jsonResponse({
          workspace_id: 'ws-1',
          actor: {
            id: ADMIN_ID,
            external_id: 'admin-1',
            display_name: 'Admin One',
            email: 'admin@example.test',
            role_level: 'admin',
          },
        }),
      );
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        '관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.',
      ),
    );
    expect(submit).toBeDisabled();
  });

  it('shows reason and retry when /me fails, and enables another person deny lift once identity arrives even while settings are pending', async () => {
    const pendingSettings = createDeferred<Response>();
    let meFails = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return pendingSettings.promise;
        if (url.includes('/me')) {
          if (meFails) return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={OTHER_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '다른 사용자 차단 해제 사유입니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');

    // When /me fails, identity is unknown so the action stays disabled with a visible alert and retry.
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(submit).toBeDisabled();

    // Retry /me -> resolves as ADMIN_ID (not OTHER_ID). Even though settings are still pending,
    // lifting another person's deny becomes enabled immediately.
    meFails = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('keeps self-deny lift disabled while Retry is held after a failed background settings read, and offers Retry when cached forbidden fails (C12)', async () => {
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
        if (url.includes('/me')) {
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');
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
      expect(submit).toHaveAccessibleDescription('직접 승인 정책을 확인하는 중입니다.'),
    );
    expect(submit).toBeDisabled();

    // Release Retry with 'forbidden' -> stays disabled with forbidden description.
    await act(async () => {
      heldRetry.resolve(jsonResponse(makeSettings({ permission_self_approval: 'forbidden' })));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(submit).toHaveAccessibleDescription(
        '관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.',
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

    // Retry succeeds with 'allowed' -> enables self-deny lift.
    settingsMode = 'allowed';
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('keeps another person deny lift enabled across a failed background /me refresh, and drops identity at once when session changes (C14)', async () => {
    const heldNewSessionMe = createDeferred<Response>();
    let meMode: 'ok' | 'error' | 'hold' = 'ok';
    configureApiClient({ basePath: '', actorId: ADMIN_ID });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          return jsonResponse(makeSettings({ permission_self_approval: 'forbidden' }));
        }
        if (url.includes('/me')) {
          if (meMode === 'error') {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          if (meMode === 'hold') return heldNewSessionMe.promise;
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={OTHER_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '다른 사용자 차단 해제 사유입니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    // Background /me refresh fails with HTTP 500 -> confirmed identity stays for this session.
    meMode = 'error';
    await act(async () => {
      await client.refetchQueries({ queryKey: ME_QUERY_KEY });
    });
    expect(client.getQueryState(ME_QUERY_KEY)?.status).toBe('error');
    expect(submit).toBeEnabled();

    // Session changes (bridge clears the shared feature query cache) -> confirmed identity is dropped at once.
    meMode = 'hold';
    act(() => {
      client.clear();
    });
    expect(submit).toBeDisabled();
  });

  it('disables self-deny lift immediately on invalidateQueries with refetchType none and restores after retry (C20)', async () => {
    let settingsMode: 'allowed' | 'forbidden' = 'allowed';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          return jsonResponse(makeSettings({ permission_self_approval: settingsMode }));
        }
        if (url.includes('/me')) {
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    // Invalidate without triggering a refetch -> cached 'allowed' is no longer confirmed.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['workspace-settings'], refetchType: 'none' });
    });
    expect(client.getQueryState(['workspace-settings'])?.isInvalidated).toBe(true);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument();

    // Retry fetches a fresh 'allowed' answer and restores submit.
    settingsMode = 'allowed';
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('renders the policy-unavailable message once below the unblock button and keeps it linked via aria-describedby (#5040)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
        }
        if (url.includes('/me')) {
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
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PermissionGrantActionForm
          kind="denies"
          id={DENY_ID}
          actorId={ADMIN_ID}
          impactText=""
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '차단 해제 사유를 입력합니다.' },
    });
    const submit = screen.getByTestId('permission-grants-submit');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      '직접 승인 정책을 확인할 수 없어 본인 차단을 해제할 수 없습니다.',
    );
    expect(alert).toHaveClass('text-text-danger-label');

    const matches = screen.getAllByText(
      '직접 승인 정책을 확인할 수 없어 본인 차단을 해제할 수 없습니다.',
    );
    expect(matches).toHaveLength(1);
    const [message] = matches;
    if (!message) throw new Error('Expected single policy-unavailable message');
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(
      '직접 승인 정책을 확인할 수 없어 본인 차단을 해제할 수 없습니다.',
    );
    // The message stands below (after) the unblock button, in the button's reason slot.
    expect(
      Boolean(submit.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument();
  });
});
