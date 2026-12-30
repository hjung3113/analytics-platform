// @vitest-environment jsdom
import {
  type PermissionDenyAdminItem,
  type PermissionGrantAdminItem,
  type PermissionGroupItem,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { DetailPanelFullscreenContext, FormSurfaceHost } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/api/types';
import { type HostNotice, type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { adminDetailFixture, ownerDetailFixture } from '../../../../test/permission-details';
import { testTime } from '../../../../test/test-support/time';
import { approveWorkspaceAdmin } from '../../../../test/workspace-admin';
import { PermissionRequestsScreen as HomePermissionRequestsScreen } from '../../../home/permission-requests/PermissionRequestsScreen';
import { DepartmentRulesScreen } from '../department-rules-screen';
import { RequestAccessButton } from '../../../../components/request-access-button';
import { PermissionGate } from '../permission-gate';
import { PermissionDirectGrantForm } from '../permission-direct-grant-form';
import { PermissionGrantDetail } from '../permission-grant-detail';
import { type PermissionGrantBatchParts, PermissionGrantsScreen } from '../permission-grants-screen';
import { GroupEditorDialog, SharePermissionGroupDialog } from '../permission-group-parts';
import { PermissionGroupsScreen } from '../permission-groups-screen';
import { PermissionRequestBatchDetail } from '../permission-request-batch-detail';
import { PermissionRequestDetail } from '../permission-request-detail';
import { PermissionRequestsScreen } from '../permission-requests-screen';
import { useDecidePermissionRequest } from '../useDecidePermissionRequest';
import { useDirectPermissionGrant } from '../useDirectPermissionGrant';
import { useBatchRevokePermission, useRevokePermission } from '../useRevokePermission';

const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;

const ACTOR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SYSTEM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GRANT_ID = '11111111-1111-4111-8111-111111111111';
const DENY_ID = '22222222-2222-4222-8222-222222222222';
const REQ_1 = '33333333-3333-4333-8333-333333333333';
const REQ_2 = '44444444-4444-4444-8444-444444444444';
const BATCH_ID = '55555555-5555-4555-8555-555555555555';
const GROUP_ID = '66666666-6666-4666-8666-666666666666';
const RULE_ID = '77777777-7777-4777-8777-777777777777';

function assertNoHangulUi(notices: readonly HostNotice[] = []) {
  const leaks: string[] = [];
  for (const el of document.body.querySelectorAll('*')) {
    const text = [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join('');
    if (HANGUL.test(text)) leaks.push(`text "${text}" on ${el.tagName}`);
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
      const value = el.getAttribute(attr) ?? '';
      if (HANGUL.test(value)) leaks.push(`${attr} "${value}" on ${el.tagName}`);
    }
  }
  for (const notice of notices) {
    if (HANGUL.test(notice.message)) leaks.push(`notice.message "${notice.message}"`);
    if (notice.description && HANGUL.test(notice.description)) leaks.push(`notice.description "${notice.description}"`);
  }
  expect(leaks).toEqual([]);
}

function mountEn(
  node: React.ReactNode,
  {
    initial = {},
    overrides = {},
    notices = [],
    approved = true,
  }: {
    initial?: Record<string, string>;
    overrides?: Partial<HostSeam>;
    notices?: HostNotice[];
    approved?: boolean;
  } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (approved) approveWorkspaceAdmin(client);
  function Host({ children }: { children: React.ReactNode }) {
    const [search, setSearch] = React.useState(initial);
    const seam = React.useMemo<HostSeam>(
      () => ({
        lang: 'en',
        time: testTime,
        canLink: () => true,
        Link: ({ to, children: content }) => <a href={to}>{content}</a>,
        notifyError: (message) => notices.push({ tone: 'error', message }),
        notifySuccess: (message) => notices.push({ tone: 'success', message }),
        useNavigate: () => (href) => {
          const parsed = new URL(href, 'http://platform.local');
          setSearch(Object.fromEntries(parsed.searchParams));
        },
        useSearch: () => search,
        useTitle: () => {},
        useHere: () => '/en-test',
        notify: (notice) => {
          notices.push(notice);
          return 'notice-1';
        },
        dismiss: () => {},
        permissionHomeHref: '/home',
        ...overrides,
      }),
      [search],
    );
    return (
      <HostSeamProvider value={seam}>
        <FormSurfaceHost lang="en">{children}</FormSurfaceHost>
      </HostSeamProvider>
    );
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Host>{node}</Host>
    </QueryClientProvider>,
  );
  return { ...view, client, notices };
}

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Permission screens English localization', () => {
  it.each([
    ['Person', 'Alice', 'alice@example.com', 'Alice · alice', 'Alice · Developer'],
    ['Person', ACTOR_A, '', 'Name unavailable', 'Name unavailable · Developer'],
    ['System Actor', 'Sync Bot', '', 'Sync Bot · System Actor', 'Sync Bot · System Actor'],
  ] as const)('renders the %s grant recipient %s in English', async (kind, name, email, option, summary) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/actors')) {
        return Response.json({
          actors: [{
            id: ACTOR_A,
            display_name: name,
            email,
            role_level: 'developer',
            actor_type: kind === 'System Actor' ? 'system' : 'internal_member',
          }],
        });
      }
      if (pathname.endsWith('/permissions/grant-options')) {
        return Response.json({
          recipient: { id: ACTOR_A, display_name: name, role_level: 'developer' },
          self_policy: 'forbidden',
          self_approval_required: false,
          candidates: [{
            capability: 'finding.manage',
            managed_system_id: null,
            governance_required: false,
            preflight: { state: 'available' },
          }],
        });
      }
      if (pathname.endsWith('/me')) {
        return Response.json({ actor: { id: ACTOR_B, display_name: 'Admin User', role_level: 'admin' } });
      }
      return Response.json({ items: [] });
    }));

    mountEn(
      <PermissionDirectGrantForm
        open
        selectionContext="test"
        managedSystemNames={{}}
        activeGrants={[]}
        cacheReturnedGrant={vi.fn()}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
      />,
    );
    if (kind === 'System Actor') {
      fireEvent.click(screen.getByRole('combobox', { name: 'Recipient type' }));
      fireEvent.click(await screen.findByRole('option', { name: kind }));
    }
    const recipient = screen.getByRole('combobox', { name: 'Recipient' });
    fireEvent.click(recipient);
    fireEvent.click(await screen.findByRole('option', { name: option }));
    expect(recipient).toHaveTextContent(option);
    expect(await screen.findByTestId('direct-grant-recipient')).toHaveTextContent(summary);
    assertNoHangulUi();
  });

  it('PermissionGrantsScreen & standalone PermissionGrantDetail localize unknown actor fallback, fullscreen toggle, and batch revocation copy', async () => {
    const grant: PermissionGrantAdminItem = {
      id: GRANT_ID,
      actor_id: ACTOR_A,
      capability: 'voc.triage',
      managed_system_id: SYSTEM_ID,
      granted_by_actor_id: ACTOR_B,
      granted_at: '2026-07-17T00:00:00.000Z',
      expires_at: null,
    };
    const deny: PermissionDenyAdminItem = {
      id: DENY_ID,
      actor_id: ACTOR_A,
      capability: 'finding.manage',
      managed_system_id: null,
      reason: 'Policy hold',
      created_by_actor_id: ACTOR_B,
      created_at: '2026-07-17T00:00:00.000Z',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
      if (pathname.endsWith('/me')) return Response.json({ actor: { id: ACTOR_B, display_name: 'Admin User', role_level: 'admin' } });
      if (pathname.endsWith('/permissions/grants')) return Response.json({ items: [grant] });
      if (pathname.endsWith('/permissions/denies')) return Response.json({ items: [deny] });
      if (pathname.endsWith('/actors')) return Response.json({ actors: [] });
      if (pathname.endsWith('/managed-systems')) return Response.json({ items: [{ id: SYSTEM_ID, name: 'Ops System', archived_at: null }] });
      if (pathname.endsWith('/settings')) return Response.json({ permission_self_approval: 'allowed' });
      return Response.json({ items: [] });
    }));

    const notices: HostNotice[] = [];
    const batchPartsRef: { current?: PermissionGrantBatchParts } = {};
    mountEn(
      <PermissionGrantsScreen
        autoSelect={false}
        renderBatch={(parts) => {
          batchPartsRef.current = parts;
          return (
            <div>
              <table>
                <thead>
                  <tr>
                    <th>{parts.copy.selectColumn}</th>
                    <th>{parts.copy.heading}</th>
                  </tr>
                </thead>
                <tbody>
                  {parts.rows.map((row) => (
                    <tr key={row.id}>
                      <td><input type="checkbox" aria-label={parts.copy.select(row.label)} /></td>
                      <td>{row.content}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" onClick={() => parts.onSuccess(2)}>trigger-batch-success</button>
              <button type="button" onClick={() => parts.onLeaveDuringWait(1, [{ label: 'Row A', reason: 'Failed' }])}>trigger-batch-leave</button>
            </div>
          );
        }}
      />,
      { initial: { selected: GRANT_ID }, notices },
    );

    expect(await screen.findByText(/Name unavailable · Triage VOC/)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Select row' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Recipient · Permission' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /^Select Name unavailable/ })).toBeInTheDocument();
    expect(batchPartsRef.current?.copy.action(2)).toBe('Revoke 2 grants');

    fireEvent.click(screen.getByRole('button', { name: 'trigger-batch-success' }));
    fireEvent.click(screen.getByRole('button', { name: 'trigger-batch-leave' }));

    // Standalone detail panel also localizes fullscreen toggle & actor fallback.
    mountEn(
      <DetailPanelFullscreenContext.Provider value={{ expanded: false, toggle: vi.fn() }}>
        <PermissionGrantDetail
          permission={{ kind: 'denies', item: deny }}
          actorNames={{}}
          managedSystemNames={{}}
          scopeTarget={null}
          permissionName="Manage Findings"
          onClose={() => undefined}
          onGrantRevoked={() => undefined}
          onSuccess={() => undefined}
        />
      </DetailPanelFullscreenContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    assertNoHangulUi(notices);
  });

  it('hooks localize API error mapper and batch revoke feedback in English', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/permissions/grants') && !pathname.includes('/revoke')) {
        return Response.json({ items: [] });
      }
      return Response.json({ code: 'permission.denied', message: 'Forbidden' }, { status: 403 });
    }));

    const notices: HostNotice[] = [];
    const probeRef: {
      current?: {
        batchSend: ReturnType<typeof useBatchRevokePermission>;
        revokeMutate: ReturnType<typeof useRevokePermission>;
        grantMutate: ReturnType<typeof useDirectPermissionGrant>;
        decideMutate: ReturnType<typeof useDecidePermissionRequest>;
      };
    } = {};

    function Probe() {
      probeRef.current = {
        batchSend: useBatchRevokePermission(vi.fn(), 2000),
        revokeMutate: useRevokePermission(vi.fn()),
        grantMutate: useDirectPermissionGrant(vi.fn()),
        decideMutate: useDecidePermissionRequest(),
      };
      return null;
    }

    mountEn(<Probe />, { notices });
    const probe = probeRef.current;
    if (!probe) throw new Error('Probe did not mount');

    const invalidBatch = await probe.batchSend.send(probe.batchSend.prepare(GRANT_ID, ''), {
      signal: new AbortController().signal,
      confirmingUnknown: false,
    });
    expect(invalidBatch.kind).toBe('refused');
    expect('message' in invalidBatch && invalidBatch.message ? HANGUL.test(invalidBatch.message) : true).toBe(false);

    await act(async () => {
      await expect(
        probe.revokeMutate.mutateAsync({ kind: 'grants', id: GRANT_ID, reason: 'Ended', idempotencyKey: 'k1' }),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(
        probe.grantMutate.mutateAsync({
          body: { actor_id: ACTOR_A, capability: 'voc.read', managed_system_id: SYSTEM_ID, reason: 'Need it' },
          idempotencyKey: 'k2',
        }),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(
        probe.decideMutate.mutateAsync({ id: REQ_1, expectedRevision: 1, action: 'reject', reason: 'No', idempotencyKey: 'k3' }),
      ).rejects.toBeInstanceOf(ApiError);
    });

    expect(notices.length).toBe(3);
    assertNoHangulUi(notices);
  });

  it('PermissionGroupsScreen, GroupEditorDialog, and SharePermissionGroupDialog render in English without Hangul', async () => {
    const group: PermissionGroupItem = {
      id: GROUP_ID,
      name: 'Ops Readers',
      description: 'Read-only access',
      kind: 'personal',
      owner: { actor_id: ACTOR_A, display_name: 'Alice' },
      capabilities: ['workspace.read'],
      shared_with: [{ actor_id: ACTOR_B, display_name: 'Bob' }],
      grant_count: null,
      can_edit: true,
      updated_at: '2026-11-17T00:00:00.000Z',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/declared-capabilities')) return Response.json({ items: [] });
      if (pathname.endsWith('/permission-groups')) return Response.json({ items: [group] });
      if (pathname.endsWith(`/permission-groups/${GROUP_ID}`)) return Response.json(group);
      if (pathname.endsWith('/actors')) {
        return Response.json({
          actors: [
            { id: ACTOR_A, display_name: 'Alice', email: 'alice@example.com', role_level: 'user', actor_type: 'internal_member' },
            { id: ACTOR_B, display_name: 'Bob', email: 'bob@example.com', role_level: 'user', actor_type: 'internal_member' },
            { id: '99999999-9999-4999-8999-999999999999', display_name: 'Carol', email: 'carol@example.com', role_level: 'user', actor_type: 'internal_member' },
          ],
        });
      }
      return Response.json({ items: [] });
    }));

    mountEn(
      <PermissionGroupsScreen
        renderDetail={(parts) => (
          <aside aria-label="Detail panel">
            <h3>{parts.title}</h3>
            {parts.body}
            {parts.footer}
          </aside>
        )}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Permission groups' })).toBeInTheDocument();
    fireEvent.click(await screen.findByText('Ops Readers'));
    expect(await screen.findByText('Read-only access')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    assertNoHangulUi();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toBeInTheDocument();
    assertNoHangulUi();

    cleanup();
    mountEn(<GroupEditorDialog kind="personal" onClose={vi.fn()} />);
    expect(await screen.findByRole('dialog', { name: 'Create personal permission group' })).toBeInTheDocument();
    assertNoHangulUi();

    cleanup();
    mountEn(<SharePermissionGroupDialog group={group} link="https://example.test/g/1" onClose={vi.fn()} />);
    const shareDialog = await screen.findByRole('dialog', { name: /Share/ });
    expect(within(shareDialog).getByRole('button', { name: 'Remove Bob' })).toBeInTheDocument();
    fireEvent.change(within(shareDialog).getByRole('searchbox', { name: 'Add by person name' }), { target: { value: 'Carol' } });
    expect(await within(shareDialog).findByRole('button', { name: 'Add Carol' })).toBeInTheDocument();
    assertNoHangulUi();
  });

  it('DepartmentRulesScreen, DepartmentRuleCreate, and DepartmentRuleDetail render in English without Hangul', async () => {
    const rule: DepartmentRuleItem = {
      id: RULE_ID,
      department: 'Engineering',
      permission_group_id: GROUP_ID,
      group_name: 'Ops Readers',
      scope_kind: 'managed_system',
      includes_managed_system: true,
      managed_system_id: SYSTEM_ID,
      scope_site: null,
      scope_room: null,
      created_by_actor_id: ACTOR_A,
      created_at: '2026-11-27T00:00:00.000Z',
    };
    const operatorGroup: PermissionGroupItem = {
      id: GROUP_ID,
      name: 'Ops Readers',
      description: null,
      kind: 'operator',
      owner: { actor_id: ACTOR_A, display_name: 'Alice' },
      capabilities: ['workspace.read', 'scope.read'],
      shared_with: [],
      grant_count: 1,
      can_edit: true,
      updated_at: '2026-11-27T00:00:00.000Z',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
      if (pathname.endsWith('/permissions/department-rules')) return Response.json({ items: [rule] });
      if (pathname.endsWith('/permission-groups')) return Response.json({ items: [operatorGroup] });
      if (pathname.endsWith('/me/permissions/declared-capabilities')) return Response.json({ items: [] });
      if (pathname.endsWith('/permission-requests/scope-candidates')) {
        return Response.json({ sites: [{ site: 'S1', label: 'Site 1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }] });
      }
      if (pathname.endsWith('/actors/resolve')) return Response.json({ actors: [{ id: ACTOR_A, display_name: 'Alice', email: '' }], teams: [] });
      if (pathname.endsWith('/managed-systems')) return Response.json({ items: [{ id: SYSTEM_ID, name: 'Ops System', archived_at: null }] });
      return Response.json({ items: [] });
    }));

    mountEn(
      <DepartmentRulesScreen
        renderDetail={(parts) => (
          <aside aria-label="Detail panel">
            <h3>{parts.title}</h3>
            {parts.body}
            {parts.footer}
          </aside>
        )}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Department rules' })).toBeInTheDocument();
    expect(await screen.findByText('Ops Readers · Managed System Ops System')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Engineering'));
    expect(await screen.findByRole('button', { name: 'Delete rule' })).toBeInTheDocument();
    assertNoHangulUi();

    fireEvent.click(screen.getByRole('button', { name: 'Create rule' }));
    expect(await screen.findByRole('radio', { name: 'Ops Readers' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Ops Readers' }));
    expect(await screen.findByRole('combobox', { name: 'Site' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Department name')).toHaveAccessibleDescription('Enter a department name.');
    assertNoHangulUi();
  });

  it.each([
    { state: 'request_access', title: 'Request access', control: 'request' },
    { state: 'pending_request', title: 'Request access', control: 'status' },
    { state: 'blocked_non_requestable', title: 'Access unavailable', control: null },
    { state: 'hidden_existence', title: 'Not found', control: null },
    { state: 'rejected', title: 'Permission request rejected', control: null },
    { state: 'expired', title: 'Permission expired', control: 'request' },
    { state: 'revoked', title: 'Permission revoked', control: 'request' },
    { state: 'summary_visible', title: 'Limited summary', control: null },
  ] as const)('PermissionGate displays the English $state state without protected content', async ({ state, title, control }) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me/permissions/check')) {
        return Response.json({
          state,
          decision: {
            allow: false,
            reason: state === 'expired' ? 'grant_expired' : 'no_grant',
            requestable: ['request_access', 'expired', 'revoked'].includes(state) ? [{ workspace_id: 'ws' }] : null,
          },
        });
      }
      if (pathname.endsWith('/actors')) {
        return Response.json({ actors: [{ id: ACTOR_A, display_name: 'Admin Alice', email: 'alice@example.com', role_level: 'admin' }] });
      }
      if (pathname.endsWith('/permission-requests/mine')) return Response.json({ requests: [] });
      return Response.json({ items: [] });
    }));

    mountEn(
      <PermissionGate capability="voc.read">
        <div>Protected</div>
      </PermissionGate>,
    );
    expect(screen.getByText('Checking access…')).toBeInTheDocument();
    assertNoHangulUi();
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.queryByText('Protected', { exact: true })).not.toBeInTheDocument();
    const request = screen.queryByRole('button', { name: 'Request access' });
    const status = screen.queryByRole('link', { name: 'View my access requests' });
    if (control === 'request') expect(request).toBeEnabled();
    else expect(request).not.toBeInTheDocument();
    if (control === 'status') {
      expect(status).toHaveAttribute('href', '/permission-requests');
      expect(screen.getByText('Your access request is under review.')).toBeInTheDocument();
    } else expect(status).not.toBeInTheDocument();
    assertNoHangulUi();
    if (state === 'request_access') {
      fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
      expect(await screen.findByRole('dialog', { name: 'Request access' })).toBeInTheDocument();
      assertNoHangulUi();
    }
  });

  it('renders the standalone request trigger in English', () => {
    mountEn(<RequestAccessButton capability="voc.read" returnRouteIntent="/home" />);
    expect(screen.getByRole('button', { name: 'Request access' })).toBeInTheDocument();
    assertNoHangulUi();
  });

  it('Admin PermissionRequestsScreen, standalone detail, risk review, decision form, and batch detail render in English without Hangul', async () => {
    const req1 = {
      id: REQ_1,
      requester_actor_id: ACTOR_A,
      requested_capability: 'workspace.admin',
      requested_managed_system_id: null,
      reason: 'Need admin for audit',
      requested_expiration: null,
      status: 'pending' as const,
      revision: 1,
      created_at: '2026-07-10T00:00:00.000Z',
    };
    const req2 = {
      ...req1,
      id: REQ_2,
      requested_capability: 'voc.read',
      batch_id: BATCH_ID,
      permission_group: { id: GROUP_ID, name: 'Ops Bundle' },
    };
    const detail1 = {
      ...adminDetailFixture(req1, true, 'allowed', {
        requester: { id: ACTOR_A, display_name: 'Alice', role_level: 'developer' },
        risk_indicators: [
          { code: 'sensitive_capability', evidence: { capability: 'workspace.admin' } },
          { code: 'workspace_scope', evidence: { managed_system_id: null } },
          { code: 'no_expiration', evidence: { requested_expiration: null } },
          { code: 'active_deny', evidence: { denies: [{ id: DENY_ID, managed_system_id: SYSTEM_ID }] } },
        ],
      }),
      approval_scope_candidates: [{ managed_system_id: null }, { managed_system_id: SYSTEM_ID }],
    };
    const detail2 = adminDetailFixture(req2, false, 'allowed');

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me/permissions/check')) return Response.json({ state: 'approved', decision: { allow: true } });
      if (pathname.endsWith('/me')) return Response.json({ actor: { id: ACTOR_A, display_name: 'Alice', role_level: 'admin' } });
      if (pathname.endsWith('/permissions/requests')) return Response.json({ requests: [req1, req2] });
      if (pathname.endsWith(`/permissions/requests/${REQ_1}`)) return Response.json(detail1);
      if (pathname.endsWith(`/permissions/requests/${REQ_2}`)) return Response.json(detail2);
      if (pathname.endsWith('/actors')) return Response.json({ actors: [{ id: ACTOR_A, display_name: 'Alice', email: 'a@example.com', role_level: 'developer', actor_type: 'internal_member' }] });
      if (pathname.endsWith('/managed-systems')) return Response.json({ items: [{ id: SYSTEM_ID, name: 'Ops System', slug: 'ops', archived_at: null }] });
      if (pathname.endsWith('/settings')) return Response.json({ permission_self_approval: 'allowed' });
      return Response.json({ items: [] });
    }));

    mountEn(
      <PermissionRequestsScreen
        autoSelect={false}
        renderDetail={(parts) => (
          <aside aria-label="Detail panel">
            <p>{parts.subtitle}</p>
            <h3>{parts.title}</h3>
            {parts.headerActions}
            {parts.body}
            {parts.footer}
          </aside>
        )}
      />,
      { initial: { selected: REQ_1 } },
    );
    expect(await screen.findByRole('heading', { name: 'Permission request review' })).toBeInTheDocument();
    expect(await screen.findByTestId('permission-request-risk-review')).toBeInTheDocument();
    expect(screen.getByText(/Reject closes only this request/)).toBeInTheDocument();
    assertNoHangulUi();

    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Approval expiration' })).toBeInTheDocument();
    assertNoHangulUi();

    cleanup();
    mountEn(
      <DetailPanelFullscreenContext.Provider value={{ expanded: false, toggle: vi.fn() }}>
        <PermissionRequestDetail
          request={detail1}
          actorName="Alice"
          managedSystemNames={{ [SYSTEM_ID]: 'Ops System' }}
          approvalSystemNames={{ [SYSTEM_ID]: 'Ops System' }}
          staleNotice
          discardedReason="Old reason"
          onClose={vi.fn()}
        />
      </DetailPanelFullscreenContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    expect(screen.getByTestId('permission-request-stale-alert')).toBeInTheDocument();
    expect(screen.getByTestId('permission-decision-reset-notice')).toBeInTheDocument();
    assertNoHangulUi();

    cleanup();
    mountEn(
      <DetailPanelFullscreenContext.Provider value={{ expanded: false, toggle: vi.fn() }}>
        <PermissionRequestBatchDetail membershipConfirmed
          id={BATCH_ID}
          rows={[req2]}
          managedSystemNames={{ [SYSTEM_ID]: 'Ops System' }}
          onClose={vi.fn()}
        />
      </DetailPanelFullscreenContext.Provider>,
    );
    expect(await screen.findByTestId('permission-request-risk-review')).toBeInTheDocument();
    assertNoHangulUi();
  });

  it('Home PermissionRequestsScreen and PermissionGroupCatalog render in English without Hangul', async () => {
    const ownerDetail = ownerDetailFixture('needs_more_info');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname.endsWith('/me')) return Response.json({ actor: { id: ACTOR_A, display_name: 'Alice', role_level: 'user' } });
      if (pathname.endsWith('/me/permissions/declared-capabilities')) return Response.json({ items: [] });
      if (pathname.endsWith('/permission-groups')) {
        return Response.json({
          items: [{
            id: GROUP_ID,
            name: 'Reader Group',
            description: null,
            kind: 'personal',
            owner: { actor_id: ACTOR_A, display_name: 'Alice' },
            capabilities: ['voc.read'],
            shared_with: [],
            grant_count: null,
            can_edit: true,
            updated_at: '2026-10-12T00:00:00.000Z',
          }],
        });
      }
      if (pathname.endsWith('/managed-systems')) return Response.json({ items: [{ id: SYSTEM_ID, name: 'Ops System', slug: 'ops', archived_at: null }] });
      if (pathname.endsWith('/permission-requests/scope-candidates')) {
        return Response.json({ sites: [{ site: 'S1', label: 'Site 1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }] });
      }
      if (pathname.endsWith('/permission-requests/mine')) {
        return Response.json({
          requests: [{
            id: ownerDetail.id,
            requested_capability: 'finding.manage',
            requested_managed_system_id: null,
            reason: 'Need access',
            requested_object_type: null,
            requested_object_id: null,
            source_object_type: null,
            source_object_id: null,
            source_action_id: null,
            requested_expiration: null,
            updated_at: '2026-10-12T00:00:00.000Z',
            status: 'needs_more_info',
            revision: 7,
            created_at: '2026-10-12T00:00:00.000Z',
            return_route_intent: '/home',
          }],
        });
      }
      if (pathname.endsWith(`/permission-requests/${ownerDetail.id}`)) return Response.json({ ...ownerDetail, latest_admin_question: { note: 'Please clarify', created_at: '2026-10-13T00:00:00.000Z' } });
      return Response.json({ items: [] });
    }));

    mountEn(<HomePermissionRequestsScreen />);
    expect(await screen.findByText('My permission requests')).toBeInTheDocument();
    expect(await screen.findByText('Please clarify', { exact: false })).toBeInTheDocument();
    assertNoHangulUi();

    fireEvent.click(screen.getByRole('combobox', { name: 'Request target' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Site and process' }));
    expect(await screen.findByRole('combobox', { name: 'Site' })).toBeInTheDocument();
    assertNoHangulUi();
  });
});
