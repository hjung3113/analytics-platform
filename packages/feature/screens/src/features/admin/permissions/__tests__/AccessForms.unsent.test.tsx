// @vitest-environment jsdom
import type {
  PermissionGrantAdminItem,
  PermissionGroupItem,
  PermissionRequestAdminDetail,
  PermissionRequestOwnerDetail,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';
import { RequestAccessButton } from '../../../../components/request-access-button';
import { OwnerPermissionRequestDialog } from '../../../home/OwnerPermissionRequestDialog';
import { PermissionGrantDetail } from '../permission-grant-detail';
import { PermissionDirectGrantForm } from '../permission-direct-grant-form';
import { GroupEditorDialog, SharePermissionGroupDialog, isGroupDraftDirty } from '../permission-group-parts';
import { PermissionRequestDetail } from '../permission-request-detail';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { permissionCheckQueryOptions } from '../../../../lib/cross-system/usePermissionCheckBridge';

const UUID1 = '10000000-0000-4000-8000-000000000001';
const UUID2 = '10000000-0000-4000-8000-000000000002';
const UUID3 = '10000000-0000-4000-8000-000000000003';
const SYSTEM = '10000000-0000-4000-8000-000000000009';
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const answer = (name: '계속 작성' | '버리기') =>
  fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const seam: HostSeam = {
  canLink: () => false,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notify: () => 'notice-1',
  dismiss: vi.fn(),
  useNavigate: () => () => undefined,
  useHere: () => '/admin/permissions',
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const ownerDetail: PermissionRequestOwnerDetail = {
  id: UUID1,
  requester_actor_id: UUID3,
  requested_capability: 'finding.manage',
  requested_managed_system_id: SYSTEM,
  requested_object_type: null,
  requested_object_id: null,
  reason: '기존 요청 사유',
  requested_expiration: null,
  source_object_type: null,
  source_object_id: null,
  source_action_id: null,
  return_route_intent: null,
  source_summary: null,
  status: 'pending',
  revision: 1,
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T00:00:00Z',
  allowed_actions: ['edit', 'withdraw'],
  editable_scope_candidates: [
    { managed_system_id: null },
    { managed_system_id: SYSTEM },
  ],
  latest_admin_question: null,
};

const grantItem: PermissionGrantAdminItem = {
  id: UUID1,
  actor_id: UUID2,
  capability: 'finding.manage',
  managed_system_id: SYSTEM,
  granted_by_actor_id: UUID3,
  granted_at: '2026-10-01T00:00:00Z',
  expires_at: null,
  authorizes: true,
} as unknown as PermissionGrantAdminItem;

const adminRequest: PermissionRequestAdminDetail = {
  id: UUID1,
  revision: 1,
  status: 'pending',
  requester_actor_id: UUID2,
  requester: { id: UUID2, display_name: '요청자', role_level: 'user' },
  requested_capability: 'finding.manage',
  requested_managed_system_id: SYSTEM,
  requested_object_type: null,
  requested_object_id: null,
  requested_expiration: null,
  reason: '권한 요청합니다',
  source_object_type: null,
  source_object_id: null,
  source_action_id: null,
  return_route_intent: null,
  source_summary: null,
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T00:00:00Z',
  allowed_actions: ['approve', 'reject', 'need_more_info'],
  approval_scope_candidates: [{ managed_system_id: SYSTEM }],
  administrative_authority: { capability: 'workspace.admin', allowed: true, is_requester: false, permission_self_approval: 'allowed' },
  effective_access: { decision: { allow: false, reason: 'none' }, scope: { kind: 'scoped', managed_system_ids: [] }, matching_grants: [], matching_denies: [] },
  risk_indicators: [],
  audit_trail: [],
} as unknown as PermissionRequestAdminDetail;

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey, { state: 'approved' });
  return render(
    <HostSeamProvider value={seam}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </HostSeamProvider>,
  );
}

const originalFetch = globalThis.fetch;
let writeStatus = 200;

beforeEach(() => {
  writeStatus = 200;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      if (writeStatus >= 400) {
        return json({ error: { code: 'internal.unexpected', message: 'failed' } }, writeStatus);
      }
      if (url.includes('/permission-groups')) {
        return json({ id: UUID1, kind: 'personal', name: '새 그룹', description: null, capabilities: ['voc.read'], owner: { actor_id: UUID3, display_name: '나' }, shared_with: [], grant_count: 0, can_edit: true, updated_at: '2026-10-01T00:00:00Z' } satisfies Partial<PermissionGroupItem>, 201);
      }
      if (url.includes('/permission-requests') && !url.includes(UUID1)) {
        return json({ id: UUID1, status: 'pending', created_at: '2026-10-01T00:00:00Z' }, 201);
      }
      if (url.includes('/withdraw')) {
        return json({ ...ownerDetail, status: 'cancelled' }, 200);
      }
      if (url.includes('/permissions/grants/') && url.includes('/revoke')) {
        return json({ id: UUID1, revoked_at: '2026-10-01T00:00:00.000Z' }, 200);
      }
      if (url.includes('/permission-grants')) {
        return json(grantItem, 201);
      }
      if (url.includes(`/permissions/requests/${UUID1}/`)) {
        return json({ id: UUID1, status: 'rejected', revision: 2, updated_at: '2026-10-01T00:00:00.000Z' }, 200);
      }
      return json({ ...ownerDetail, revision: 2 }, 200);
    }
    if (url.includes('/permission-requests/mine') || url.includes('/permission-requests/me')) {
      return json({ requests: [] });
    }
    if (url.includes(`/permission-requests/${UUID1}`)) {
      return json(ownerDetail);
    }
    if (url.includes('/managed-systems')) {
      return json({ items: [{ id: SYSTEM, name: 'MARS', archived_at: null }] });
    }
    if (url.includes('/actors')) {
      return json({
        actors: [
          { id: UUID2, display_name: '대상 사용자', email: 'u2@example.test', actor_type: 'internal_member', role_level: 'user' },
          { id: UUID3, display_name: '관리자', email: 'u3@example.test', actor_type: 'internal_member', role_level: 'admin' },
          { id: '10000000-0000-4000-8000-000000000004', display_name: '공유 대상 B', email: 'u4@example.test', actor_type: 'internal_member', role_level: 'user' },
        ],
      });
    }
    if (url.includes('/me')) {
      return json({ actor: { id: UUID3, display_name: '관리자', role_level: 'admin' } });
    }
    if (url.includes('/settings')) {
      return json({ permission_self_approval: 'allowed' });
    }
    if (url.includes('/declared-capabilities')) {
      return json({ items: [] });
    }
    if (url.includes('/permission-groups')) {
      return json({ items: [] });
    }
    return json({ items: [] });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe('1. RequestAccessButton unsent text (#4801)', () => {
  it('keeps text when closing dialog without asking, asks on reload when typed, does not ask after submit', async () => {
    wrap(<RequestAccessButton capability="finding.manage" managedSystemId={SYSTEM} returnRouteIntent="/findings" />);
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
    expect(reloadAsks()).toBe(false);

    fireEvent.change(screen.getByTestId('permission-request-reason'), { target: { value: '분석 권한 필요' } });
    expect(reloadAsks()).toBe(true);

    // Closing keeps text without asking.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(asking()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
    expect(screen.getByTestId('permission-request-reason')).toHaveValue('분석 권한 필요');

    // Successful submit clears the guard.
    fireEvent.click(screen.getByRole('button', { name: '요청 제출' }));
    await screen.findByTestId('permission-request-id');
    expect(reloadAsks()).toBe(false);
  });
});

describe('2. OwnerPermissionRequestDialog unsent text (#4801)', () => {
  it('does not ask on prefilled values, asks on edit or withdraw reason, keeps on 계속 작성, discards once on 버리기', async () => {
    const onClose = vi.fn();
    wrap(<OwnerPermissionRequestDialog id={UUID1} onClose={onClose} />);
    const reason = await screen.findByLabelText('사유');
    expect(reloadAsks()).toBe(false);

    // Edit reason -> asks on close and reload.
    fireEvent.change(reason, { target: { value: '수정한 요청 사유' } });
    expect(reloadAsks()).toBe(true);
    fireEvent.click(screen.getByTestId('owner-request-close'));
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason).toHaveValue('수정한 요청 사유');
    expect(onClose).not.toHaveBeenCalled();

    // Revert to prefilled -> clean again.
    fireEvent.change(reason, { target: { value: '기존 요청 사유' } });
    expect(reloadAsks()).toBe(false);

    // Withdraw reason -> small cancel keeps text, dialog close asks.
    fireEvent.click(screen.getByRole('button', { name: '요청 철회' }));
    const withdrawInput = await screen.findByLabelText(/철회 사유/);
    fireEvent.change(withdrawInput, { target: { value: '더 이상 불필요' } });
    expect(reloadAsks()).toBe(true);
    fireEvent.click(within(screen.getByTestId('owner-withdraw-confirmation')).getByRole('button', { name: '취소' }));
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByTestId('owner-request-close'));
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
    expect(asking()).toBeNull();
  });
});

describe('3. PermissionGrantActionForm + PermissionGrantDetail unsent text (#4801)', () => {
  it('asks on close and reload when revoke reason is typed, does not ask when empty', async () => {
    const onClose = vi.fn();
    wrap(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: grantItem }}
        actorNames={{ [UUID2]: '대상 사용자' }}
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={onClose}
        onGrantRevoked={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );
    const reason = screen.getByRole('textbox');
    expect(reloadAsks()).toBe(false);

    fireEvent.change(reason, { target: { value: '업무 종료로 회수' } });
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason).toHaveValue('업무 종료로 회수');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('never asks after a successful revoke send', async () => {
    const onClose = vi.fn();
    const onSuccess = vi.fn();
    wrap(
      <PermissionGrantDetail
        permission={{ kind: 'grants', item: grantItem }}
        actorNames={{ [UUID2]: '대상 사용자' }}
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        scopeTarget={null}
        permissionName="Finding 관리"
        onClose={onClose}
        onGrantRevoked={vi.fn()}
        onSuccess={onSuccess}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '업무 종료로 회수' } });
    fireEvent.click(screen.getByTestId('permission-grants-submit'));
    const confirmDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '권한 취소' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());

    expect(reloadAsks()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('6. PermissionDirectGrantForm unsent text (#4801)', () => {
  const cancelButton = () => {
    const button = screen.getAllByRole('button', { name: '취소' }).at(-1);
    if (!button) throw new Error('missing cancel button');
    return button;
  };
  const SYS_ACTOR = '10000000-0000-4000-8000-000000000055';
  const grantOptionsFor = (actorId: string) => ({
    recipient: { id: actorId, display_name: actorId === SYS_ACTOR ? '시스템 봇' : '대상 사용자', role_level: 'developer' },
    self_policy: 'allowed',
    self_approval_required: true,
    candidates: [
      {
        capability: 'voc.triage',
        managed_system_id: SYSTEM,
        governance_required: false,
        preflight: { state: 'available' },
      },
      {
        capability: 'scope.read',
        managed_system_id: null,
        scope_kinds: ['site', 'site_room'],
        governance_required: false,
        preflight: { state: 'available' },
      },
    ],
  });

  it('asks on Cancel, X, Escape, reload and leave when recipient or reason is changed, and stays clean when nothing changed', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/actors')) {
        return json({
          actors: [
            { id: UUID2, display_name: '대상 사용자', email: 'u2@example.test', actor_type: 'internal_member' },
            { id: SYS_ACTOR, display_name: '시스템 봇', email: '', actor_type: 'system' },
          ],
        });
      }
      if (url.includes('/permissions/grant-options')) return json(grantOptionsFor(UUID2));
      if (url.includes('/permission-groups')) return json({ items: [] });
      return prevFetch(input, init);
    }) as typeof globalThis.fetch;

    const onOpenChange = vi.fn();
    wrap(
      <PermissionDirectGrantForm
        open
        selectionContext="grants:"
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        activeGrants={[]}
        cacheReturnedGrant={vi.fn()}
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );

    // Clean: Cancel closes without asking.
    expect(reloadAsks()).toBe(false);
    fireEvent.click(cancelButton());
    expect(asking()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    // Pick recipient kind -> dirty, asks on Cancel & Escape & reload.
    fireEvent.click(screen.getByRole('combobox', { name: '대상자 유형' }));
    fireEvent.click(await screen.findByRole('option', { name: '시스템 Actor' }));
    await waitFor(() => expect(reloadAsks()).toBe(true));

    fireEvent.click(cancelButton());
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId('permission-direct-grant-dialog'), { key: 'Escape' });
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps a prefilled draft clean even when a system actor kind is restored late from the actor list, and asks once changed', async () => {
    let releaseActors!: () => void;
    const actorsGate = new Promise<void>((resolve) => { releaseActors = resolve; });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/actors')) {
        await actorsGate;
        return json({
          actors: [{ id: SYS_ACTOR, display_name: '시스템 봇', email: '', actor_type: 'system' }],
        });
      }
      if (url.includes('/permissions/grant-options')) return json(grantOptionsFor(SYS_ACTOR));
      if (url.includes('/permission-groups')) return json({ items: [] });
      return prevFetch(input, init);
    }) as typeof globalThis.fetch;

    const onOpenChange = vi.fn();
    const draft = {
      actorId: SYS_ACTOR,
      capability: 'voc.triage',
      managedSystemId: SYSTEM,
      reason: '사전 입력 사유',
      expirationDate: '',
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    client.setQueryData(permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey, { state: 'approved' });
    const formProps = {
      draft,
      selectionContext: 'grants:',
      managedSystemNames: { [SYSTEM]: 'MARS' },
      activeGrants: [],
      cacheReturnedGrant: vi.fn(),
      onOpenChange,
      onCreated: vi.fn(),
    };
    const view = render(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open={false} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );
    view.rerender(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    const reason = await screen.findByRole('textbox', { name: /사유/ });
    expect(reason).toHaveValue('사전 입력 사유');
    expect(reloadAsks()).toBe(false);

    // Actor list arrives late and restores recipientKind to 'system': still clean.
    releaseActors();
    await screen.findByTestId('direct-grant-system-actor-note');
    expect(reloadAsks()).toBe(false);

    // Cancel without editing does not ask.
    fireEvent.click(cancelButton());
    expect(asking()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    // Edit reason -> dirty -> asks on Cancel.
    fireEvent.change(reason, { target: { value: '변경된 사유' } });
    await waitFor(() => expect(reloadAsks()).toBe(true));
    fireEvent.click(cancelButton());
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason).toHaveValue('변경된 사유');
  });

  it('asks through the same guard when clicking an error callout link that leaves the dialog', async () => {
    const navigate = vi.fn();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST' && url.includes('/permissions/grants')) {
        return json({
          code: 'conflict.capability_already_denied',
          message: 'denied',
          detail: { lift_route: '/admin/permissions/grants?tab=denies' },
        }, 409);
      }
      if (url.includes('/me')) {
        return json({
          actor: { id: UUID3, external_id: 'admin-1', email: 'admin@example.test', display_name: '관리자', role_level: 'admin' },
          workspace_id: 'ws-1',
        });
      }
      if (url.includes('/actors')) {
        return json({
          actors: [{ id: UUID2, display_name: '대상 사용자', email: 'u2@example.test', actor_type: 'internal_member' }],
        });
      }
      if (url.includes('/permissions/grant-options')) return json(grantOptionsFor(UUID2));
      if (url.includes('/permission-groups')) return json({ items: [] });
      return prevFetch(input, init);
    }) as typeof globalThis.fetch;

    const onOpenChange = vi.fn();
    const linkSeam: HostSeam = {
      ...seam,
      canLink: () => true,
      Link: ({ to, children, onClick }) => (
        <a
          href={to}
          onClick={(e) => {
            (onClick as ((ev: React.MouseEvent) => void) | undefined)?.(e);
            if (!e.defaultPrevented) {
              e.preventDefault();
              navigate(to);
            }
          }}
        >
          {children}
        </a>
      ),
      useNavigate: () => navigate,
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    client.setQueryData(permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey, { state: 'approved' });
    const formProps = {
      draft: {
        actorId: UUID2,
        capability: 'voc.triage',
        managedSystemId: SYSTEM,
        reason: '',
        expirationDate: '',
      },
      selectionContext: 'grants:',
      managedSystemNames: { [SYSTEM]: 'MARS' },
      activeGrants: [],
      cacheReturnedGrant: vi.fn(),
      onOpenChange,
      onCreated: vi.fn(),
    };
    const view = render(
      <HostSeamProvider value={linkSeam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open={false} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );
    view.rerender(
      <HostSeamProvider value={linkSeam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    const reason = await screen.findByRole('textbox', { name: /사유/ });
    fireEvent.change(reason, { target: { value: '권한 부여 사유' } });
    fireEvent.click(screen.getByTestId('direct-grant-submit'));

    const denyLink = await screen.findByRole('link', { name: '차단 해제 화면 보기' });
    fireEvent.click(denyLink);
    expect(asking()).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();

    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(denyLink);
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(navigate).toHaveBeenCalledWith('/admin/permissions/grants?tab=denies');
  });

  const OTHER_ACTOR = '10000000-0000-4000-8000-000000000004';
  const mockRecipientFetch = () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/actors')) {
        return json({
          actors: [
            { id: UUID2, display_name: '대상 사용자', email: 'u2@example.test', actor_type: 'internal_member' },
            { id: OTHER_ACTOR, display_name: '다른 대상', email: 'u4@example.test', actor_type: 'internal_member' },
            { id: SYS_ACTOR, display_name: '시스템 봇', email: '', actor_type: 'system' },
          ],
        });
      }
      if (url.includes('/permissions/grant-options')) {
        const requested = new URL(url, 'http://localhost').searchParams.get('actor_id') ?? UUID2;
        const name = requested === SYS_ACTOR ? '시스템 봇' : requested === OTHER_ACTOR ? '다른 대상' : '대상 사용자';
        return json({
          ...grantOptionsFor(requested),
          recipient: { id: requested, display_name: name, role_level: 'developer' },
        });
      }
      if (url.includes('/permission-groups')) return json({ items: [] });
      return prevFetch(input, init);
    }) as typeof globalThis.fetch;
  };

  it('asks before switching recipient when fields are dirty, keeps on 계속 작성, discards to new recipient on 버리기, and Cancel still asks', async () => {
    mockRecipientFetch();
    const onOpenChange = vi.fn();
    wrap(
      <PermissionDirectGrantForm
        open
        selectionContext="grants:"
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        activeGrants={[]}
        cacheReturnedGrant={vi.fn()}
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );

    const actorSelect = screen.getByRole('combobox', { name: '대상자' });
    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /대상 사용자/ }));
    const reason = await screen.findByRole('textbox', { name: /사유/ });
    fireEvent.change(reason, { target: { value: '직접 부여 사유' } });

    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /다른 대상/ }));
    expect(asking()).toBeVisible();

    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(actorSelect).toHaveTextContent('대상 사용자');
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue('직접 부여 사유');

    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /다른 대상/ }));
    expect(asking()).toBeVisible();

    answer('버리기');
    await waitFor(() => expect(asking()).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(actorSelect).toHaveTextContent('다른 대상');
    await waitFor(() => expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue(''));

    fireEvent.click(cancelButton());
    expect(asking()).toBeVisible();
  });

  it('asks before changing recipient kind when it clears a dirty recipient, keeps on 계속 작성, clears on 버리기, and Cancel still asks', async () => {
    mockRecipientFetch();
    const onOpenChange = vi.fn();
    wrap(
      <PermissionDirectGrantForm
        open
        selectionContext="grants:"
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        activeGrants={[]}
        cacheReturnedGrant={vi.fn()}
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );

    const kindSelect = screen.getByRole('combobox', { name: '대상자 유형' });
    const actorSelect = screen.getByRole('combobox', { name: '대상자' });
    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /대상 사용자/ }));
    const reason = await screen.findByRole('textbox', { name: /사유/ });
    fireEvent.change(reason, { target: { value: '직접 부여 사유' } });

    fireEvent.click(kindSelect);
    fireEvent.click(await screen.findByRole('option', { name: '시스템 Actor' }));
    expect(asking()).toBeVisible();

    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(kindSelect).toHaveTextContent('사람');
    expect(actorSelect).toHaveTextContent('대상 사용자');
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue('직접 부여 사유');

    fireEvent.click(kindSelect);
    fireEvent.click(await screen.findByRole('option', { name: '시스템 Actor' }));
    expect(asking()).toBeVisible();

    answer('버리기');
    await waitFor(() => expect(asking()).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(kindSelect).toHaveTextContent('시스템 Actor');
    expect(actorSelect).not.toHaveTextContent('대상 사용자');
    expect(screen.queryByRole('textbox', { name: /사유/ })).toBeNull();

    fireEvent.click(cancelButton());
    expect(asking()).toBeVisible();
  });

  it('does not ask when switching recipient or kind with untouched fields or an unchanged prefilled draft', async () => {
    mockRecipientFetch();
    const { unmount } = wrap(
      <PermissionDirectGrantForm
        open
        selectionContext="grants:"
        managedSystemNames={{ [SYSTEM]: 'MARS' }}
        activeGrants={[]}
        cacheReturnedGrant={vi.fn()}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
      />,
    );

    const kindSelect = screen.getByRole('combobox', { name: '대상자 유형' });
    const actorSelect = screen.getByRole('combobox', { name: '대상자' });
    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /대상 사용자/ }));
    await screen.findByRole('textbox', { name: /사유/ });

    // Switching recipient with untouched fields does not ask.
    fireEvent.click(actorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /다른 대상/ }));
    expect(asking()).toBeNull();
    expect(actorSelect).toHaveTextContent('다른 대상');

    // Switching kind with untouched fields does not ask.
    fireEvent.click(kindSelect);
    fireEvent.click(await screen.findByRole('option', { name: '시스템 Actor' }));
    expect(asking()).toBeNull();
    expect(kindSelect).toHaveTextContent('시스템 Actor');
    expect(screen.queryByRole('textbox', { name: /사유/ })).toBeNull();
    unmount();

    // Prefilled draft whose fields were not changed does not ask on recipient switch.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    client.setQueryData(permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey, { state: 'approved' });
    const formProps = {
      draft: {
        actorId: UUID2,
        capability: 'voc.triage',
        managedSystemId: SYSTEM,
        reason: '사전 입력 사유',
        expirationDate: '',
      },
      selectionContext: 'grants:',
      managedSystemNames: { [SYSTEM]: 'MARS' },
      activeGrants: [],
      cacheReturnedGrant: vi.fn(),
      onOpenChange: vi.fn(),
      onCreated: vi.fn(),
    };
    const view = render(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open={false} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );
    view.rerender(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <PermissionDirectGrantForm {...formProps} open />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    expect(await screen.findByRole('textbox', { name: /사유/ })).toHaveValue('사전 입력 사유');
    const draftActorSelect = screen.getByRole('combobox', { name: '대상자' });
    fireEvent.click(draftActorSelect);
    fireEvent.click(await screen.findByRole('option', { name: /다른 대상/ }));
    expect(asking()).toBeNull();
    expect(draftActorSelect).toHaveTextContent('다른 대상');
    await waitFor(() => expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue(''));
  });

  it.each(['single', 'group'] as const)(
    'C9: a late settlement from a closed direct grant form does not unlock the reopened form (%s branch)',
    async (branch) => {
      const pendingResponses: Array<{ resolve: (res: Response) => void }> = [];
      const groupItem: PermissionGroupItem = {
        id: UUID1,
        name: '운영 묶음',
        description: null,
        kind: 'operator',
        owner: { actor_id: UUID3, display_name: '관리자' },
        capabilities: ['voc.triage', 'voc.read'],
        shared_with: [],
        grant_count: 0,
        can_edit: true,
        updated_at: '2026-11-17T00:00:00.000Z',
      };
      const prevFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && (url.includes('/permissions/grants/batch') || url.includes('/permissions/grants'))) {
          return new Promise<Response>((resolve) => {
            pendingResponses.push({ resolve });
          });
        }
        if (url.includes('/me')) {
          return json({
            actor: { id: UUID3, external_id: 'admin-1', email: 'admin@example.test', display_name: '관리자', role_level: 'admin' },
            workspace_id: 'ws-1',
          });
        }
        if (url.includes('/actors')) {
          return json({
            actors: [{ id: UUID2, display_name: '대상 사용자', email: 'u2@example.test', actor_type: 'internal_member' }],
          });
        }
        if (url.includes('/permissions/grant-options')) {
          return json({
            recipient: { id: UUID2, display_name: '대상 사용자', role_level: 'developer' },
            self_policy: 'allowed',
            self_approval_required: false,
            candidates: [
              { capability: 'voc.triage', managed_system_id: SYSTEM, governance_required: false, preflight: { state: 'available' } },
              { capability: 'voc.read', managed_system_id: SYSTEM, governance_required: false, preflight: { state: 'available' } },
            ],
          });
        }
        if (url.includes('/permission-groups')) return json({ items: [groupItem] });
        return prevFetch(input, init);
      }) as typeof globalThis.fetch;

      const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
      client.setQueryData(permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey, { state: 'approved' });
      const baseProps = {
        draft: {
          actorId: UUID2,
          capability: 'voc.triage',
          managedSystemId: SYSTEM,
          reason: '',
          expirationDate: '',
        },
        selectionContext: 'grants:',
        managedSystemNames: { [SYSTEM]: 'MARS' },
        activeGrants: [],
        cacheReturnedGrant: vi.fn(),
        onCreated: vi.fn(),
      };
      const renderForm = (open: boolean, onOpenChange = vi.fn()) => (
        <HostSeamProvider value={seam}>
          <QueryClientProvider client={client}>
            <PermissionDirectGrantForm {...baseProps} open={open} onOpenChange={onOpenChange} />
          </QueryClientProvider>
        </HostSeamProvider>
      );

      const submitForm = async (reasonText: string) => {
        if (branch === 'group') {
          fireEvent.click(await screen.findByRole('button', { name: '운영 묶음' }));
          fireEvent.click(screen.getByRole('combobox', { name: '권한 그룹에 적용할 시스템' }));
          fireEvent.click(await screen.findByRole('option', { name: 'MARS' }));
        }
        const reason = await screen.findByRole('textbox', { name: /사유/ });
        fireEvent.change(reason, { target: { value: reasonText } });
        await waitFor(() => expect(screen.getByTestId('direct-grant-submit')).toBeEnabled());
        fireEvent.click(screen.getByTestId('direct-grant-submit'));
      };

      const onOpenChange = vi.fn();
      const view = render(renderForm(false, onOpenChange));
      view.rerender(renderForm(true, onOpenChange));

      // Submit request A and close form A via 버리기 while A is still pending.
      await submitForm('첫 번째 부여 사유');
      await waitFor(() => expect(pendingResponses).toHaveLength(1));
      expect(screen.getByRole('combobox', { name: '대상자' })).toBeDisabled();

      fireEvent.click(cancelButton());
      expect(asking()).toBeVisible();
      answer('버리기');
      expect(onOpenChange).toHaveBeenCalledWith(false);

      // Host closes A, then reopens B.
      view.rerender(renderForm(false, onOpenChange));
      view.rerender(renderForm(true, onOpenChange));
      expect(await screen.findByRole('combobox', { name: '대상자' })).toBeEnabled();

      // Submit request B -> recipient and kind selects become locked.
      await submitForm('두 번째 부여 사유');
      await waitFor(() => expect(pendingResponses).toHaveLength(2));
      expect(screen.getByRole('combobox', { name: '대상자' })).toBeDisabled();
      expect(screen.getByRole('combobox', { name: '대상자 유형' })).toBeDisabled();

      // Late answer of closed form A settles: form B's busy lock MUST stay active.
      const okItem = { id: UUID1, actor_id: UUID2, capability: 'voc.triage', managed_system_id: SYSTEM };
      await act(async () => {
        pendingResponses[0]?.resolve(json(branch === 'group' ? { items: [okItem] } : okItem));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole('combobox', { name: '대상자' })).toBeDisabled();
      expect(screen.getByRole('combobox', { name: '대상자 유형' })).toBeDisabled();

      // Now settle B -> form B unlocks.
      await act(async () => {
        pendingResponses[1]?.resolve(json(branch === 'group' ? { items: [okItem] } : okItem));
      });
      await waitFor(() => expect(screen.getByRole('combobox', { name: '대상자' })).toBeEnabled());
    },
  );
});

describe('4. GroupEditorDialog & SharePermissionGroupDialog unsent text (#4801)', () => {
  it('asks on cancel and reload when name or description is typed, does not ask when clean', async () => {
    const onClose = vi.fn();
    wrap(<GroupEditorDialog kind="personal" onClose={onClose} />);
    expect(reloadAsks()).toBe(false);

    const name = screen.getByLabelText('이름');
    fireEvent.change(name, { target: { value: '내 권한 묶음' } });
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(name).toHaveValue('내 권한 묶음');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('treats reordered capabilities and shared people as clean sets', async () => {
    expect(
      isGroupDraftDirty(
        { name: '묶음', description: '설명', capabilities: ['voc.triage', 'voc.read'] },
        { name: '묶음', description: '설명', capabilities: ['voc.read', 'voc.triage'] },
      ),
    ).toBe(false);

    const onClose = vi.fn();
    const UUID4 = '10000000-0000-4000-8000-000000000004';
    const group: PermissionGroupItem = {
      id: UUID1,
      kind: 'personal',
      name: '공유 묶음',
      description: null,
      capabilities: ['voc.read'],
      owner: { actor_id: UUID3, display_name: '관리자' },
      shared_with: [
        { actor_id: UUID2, display_name: '대상 사용자' },
        { actor_id: UUID4, display_name: '공유 대상 B' },
      ],
      grant_count: 0,
      can_edit: true,
      updated_at: '2026-10-01T00:00:00Z',
    };
    wrap(<SharePermissionGroupDialog group={group} link="https://example.test/g/1" onClose={onClose} />);
    expect(reloadAsks()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /대상 사용자.*공유 해제/ }));
    expect(reloadAsks()).toBe(true);

    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: '대상 사용자' } });
    fireEvent.click(await screen.findByRole('button', { name: /대상 사용자.*추가/ }));

    expect(reloadAsks()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('5. PermissionRequestDecisionForm + PermissionRequestDetail unsent text (#4801)', () => {
  it('asks on close and reload when decision or reason is entered, keeps on 계속 작성, discards once on 버리기', async () => {
    const onClose = vi.fn();
    wrap(
      <PermissionRequestDetail
        request={adminRequest}
        actorName="요청자"
        approvalSystemNames={{ [SYSTEM]: 'MARS' }}
        onClose={onClose}
      />,
    );
    expect(reloadAsks()).toBe(false);

    const reason = screen.getByRole('textbox', { name: /사유/ });
    fireEvent.change(reason, { target: { value: '요청 범위 과다' } });
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason).toHaveValue('요청 범위 과다');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeVisible();
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('never asks after a successful decision send', async () => {
    const onClose = vi.fn();
    const onDecisionSucceeded = vi.fn();
    wrap(
      <PermissionRequestDetail
        request={adminRequest}
        actorName="요청자"
        approvalSystemNames={{ [SYSTEM]: 'MARS' }}
        onDecisionSucceeded={onDecisionSucceeded}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByRole('textbox', { name: /사유/ }), { target: { value: '요청 범위 조정 필요' } });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(onDecisionSucceeded).toHaveBeenCalledOnce());

    expect(reloadAsks()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('resets expirationMode, expirationDate, scopeChoice and scopeNarrow on route discard while staying mounted', async () => {
    const SYSTEM2 = '10000000-0000-4000-8000-000000000010';
    const latestGuard: { current: FormSurfaceGuardProps | null } = { current: null };
    function CaptureGuard(props: FormSurfaceGuardProps) {
      latestGuard.current = props;
      return null;
    }
    const multiScopeRequest: PermissionRequestAdminDetail = {
      ...adminRequest,
      requested_expiration: '2027-01-15T23:59:59.000Z',
      approval_scope_candidates: [{ managed_system_id: SYSTEM }, { managed_system_id: SYSTEM2 }],
    };
    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <PermissionRequestDetail
          request={multiScopeRequest}
          actorName="요청자"
          approvalSystemNames={{ [SYSTEM]: 'MARS', [SYSTEM2]: 'CLAS' }}
          onClose={vi.fn()}
        />
      </FormSurfaceHost>,
    );
    expect(latestGuard.current?.dirty).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    // Change expirationMode to clear (만료 없음)
    fireEvent.click(screen.getByRole('radio', { name: '만료 없음' }));
    // Change scopeChoice to SYSTEM2
    fireEvent.click(screen.getByRole('combobox', { name: /승인 범위/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'CLAS' }));
    expect(latestGuard.current?.dirty).toBe(true);

    // Simulate route-change discard while form stays mounted.
    React.act(() => {
      latestGuard.current?.onDiscard();
    });
    await waitFor(() => expect(latestGuard.current?.dirty).toBe(false));
  });
});
