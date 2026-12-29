import type { PermissionGrantOptions } from '@ap/feature-shared';
import { focusManager, onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { permissionGrantOptionsKey } from '../../../../lib/api/permission-admin';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { PermissionDirectGrantForm } from '../permission-direct-grant-form';

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MANAGED_SYSTEM_ID = '11111111-1111-4111-8111-111111111111';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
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

function makeOptions(selfPolicy: 'allowed' | 'forbidden'): PermissionGrantOptions {
  return {
    recipient: {
      id: ADMIN_ID,
      display_name: 'Admin One',
      role_level: 'admin',
    },
    self_policy: selfPolicy,
    self_approval_required: selfPolicy === 'allowed',
    candidates: [
      {
        capability: 'voc.read',
        managed_system_id: MANAGED_SYSTEM_ID,
        governance_required: false,
        preflight: { state: 'available' },
      },
    ],
  } as PermissionGrantOptions;
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe('PermissionDirectGrantForm self-grant policy confirmation (C18, #4989)', () => {
  it('disables self-grant when options refresh is paused offline and restores after reconnect with a fresh answer', async () => {
    const freshOptions = createDeferred<Response>();
    let optionsCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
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
        if (url.includes('/workspace/actors')) {
          return jsonResponse({
            items: [
              {
                id: ADMIN_ID,
                external_id: 'admin-1',
                display_name: 'Admin One',
                email: 'admin@example.test',
                role_level: 'admin',
                actor_type: 'internal_member',
              },
            ],
          });
        }
        if (url.includes('/permissions/grant-options')) {
          optionsCalls += 1;
          if (optionsCalls === 1) return jsonResponse(makeOptions('allowed'));
          return freshOptions.promise;
        }
        if (url.includes('/permission-groups')) {
          return jsonResponse({ items: [] });
        }
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const draft = {
      actorId: ADMIN_ID,
      capability: 'voc.read',
      managedSystemId: MANAGED_SYSTEM_ID,
      reason: '',
      expirationDate: '',
    };
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <PermissionDirectGrantForm
          open={false}
          selectionContext="grants:"
          managedSystemNames={{ [MANAGED_SYSTEM_ID]: 'System Alpha' }}
          activeGrants={[]}
          cacheReturnedGrant={() => undefined}
          onOpenChange={() => undefined}
          onCreated={() => undefined}
        />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <PermissionDirectGrantForm
          open
          draft={draft}
          selectionContext="grants:"
          managedSystemNames={{ [MANAGED_SYSTEM_ID]: 'System Alpha' }}
          activeGrants={[]}
          cacheReturnedGrant={() => undefined}
          onOpenChange={() => undefined}
          onCreated={() => undefined}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId('permission-direct-grant-dialog');
    await waitFor(() => expect(within(dialog).getByTestId('direct-grant-fields')).toBeInTheDocument());

    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '운영 점검을 위한 직접 부여 사유입니다.' },
    });
    fireEvent.change(within(dialog).getByLabelText(/정책 근거/), {
      target: { value: '운영 정책 §4.3 긴급 직접 부여 근거' },
    });
    fireEvent.change(within(dialog).getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '같은 범위 검토자 전원 부재로 직접 부여' },
    });

    const submit = within(dialog).getByTestId('direct-grant-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    // Lose connectivity and return to the tab -> options refresh starts paused with cached Allowed data.
    act(() => {
      focusManager.setFocused(false);
      onlineManager.setOnline(false);
      focusManager.setFocused(true);
    });

    const optionsKey = permissionGrantOptionsKey(ADMIN_ID);
    await waitFor(() => {
      const state = client.getQueryState(optionsKey);
      expect(state?.status).toBe('success');
      expect(state?.fetchStatus).toBe('paused');
    });
    expect(submit).toBeDisabled();

    // Reconnect -> paused refresh resumes in flight; submit stays disabled until the fresh answer lands.
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(optionsCalls).toBe(2));
    expect(submit).toBeDisabled();

    // Fresh Allowed answer restores submit.
    await act(async () => {
      freshOptions.resolve(jsonResponse(makeOptions('allowed')));
      await Promise.resolve();
    });
    await waitFor(() => expect(submit).toBeEnabled());
  });
});
