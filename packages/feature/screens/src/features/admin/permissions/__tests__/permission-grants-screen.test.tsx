import { focusManager, onlineManager, QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { fieldRows, pairRow, wideRow } from '../../../../test/field-rows';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { readAdminList } from '../../../../lib/api/admin-read-denial';
import { permissionGrantOptionsKey } from '../../../../lib/api/permission-admin';
import { permissionCheckQueryOptions } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { ApiError } from '../../../../lib/api/types';
import { HeadTargetHost } from '../../../../test/primary-action-host';
import { parseWith } from '../../../../test/parse-with';
import { type GrantListItem, permissionGrantsListQuery, useBatchRevokePermission } from '../useRevokePermission';
import {
  directPermissionGrantSchema,
  directPermissionGrantBatchSchema,
  listPermissionDeniesResponseSchema,
  listPermissionGrantsResponseSchema,
  permissionDenyAdminItemSchema,
  permissionGrantAdminItemSchema,
  permissionGrantOptionsSchema,
  revokePermissionBodySchema,
  revokePermissionResultSchema,
} from '@ap/feature-shared';

const apiRequestMock = vi.hoisted(() => vi.fn());
const fetchManagedSystemsMock = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const useMeMock = vi.hoisted(() => vi.fn());
const useWorkspaceSettingsMock = vi.hoisted(() => vi.fn());
const workspaceActorsMock = vi.hoisted(() => ({
  actors: null as Array<{
    id: string;
    display_name: string;
    email: string;
    actor_type: 'internal_member' | 'system';
  }> | null,
}));

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
}));
vi.mock('../../../../lib/api/me', () => ({ useMeBridge: useMeMock }));
vi.mock('../../settings/use-workspace-settings.js', () => ({
  useWorkspaceSettings: useWorkspaceSettingsMock,
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    ListShell: ({
      toolbar,
      tabs,
      notice,
      list,
      detailPanel,
    }: {
      toolbar?: { title?: string; subtitle?: string; actions?: React.ReactNode };
      tabs?: React.ReactNode;
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div data-shell="list">
        <header>
          <h2>{toolbar?.title}</h2>
          <span>{toolbar?.subtitle}</span>
          {toolbar?.actions}
        </header>
        {tabs}
        {notice}
        {list}
        {detailPanel}
      </div>
    ),
  };
});
vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiRequest: apiRequestMock,
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: fetchManagedSystemsMock,
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({
    isPending: false,
    isError: false,
    actors: workspaceActorsMock.actors ?? [
      {
        id: RECIPIENT_ID,
        display_name: 'Actor One',
        email: 'actor-one@example.com',
        actor_type: 'internal_member',
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        display_name: 'Actor Two',
        email: 'actor-two@example.com',
        actor_type: 'internal_member',
      },
      {
        id: SELF_ACTOR_ID,
        display_name: 'Admin One',
        email: 'admin-one@example.com',
        actor_type: 'internal_member',
      },
    ],
  }),
}));

import { ADMIN_PERMISSIONS_COPY } from '../../../../lib/copy/admin-permissions';
import { PermissionGrantsScreen } from '../permission-grants-screen';
import { isPermissionGrantsSearchValueValid, permissionGrantsSearchSchema } from '../permission-grants-search';
import { permissionDeniesListKey, permissionGrantsListKey } from '../useRevokePermission';
import { WORKSPACE_ADMIN_CHECK_KEY } from '../../../../test/workspace-admin';

const GRANT_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_GRANT_ID = '22222222-2222-4222-8222-222222222222';
const DENY_ID = '33333333-3333-4333-8333-333333333333';
const MANAGED_SYSTEM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RECIPIENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SELF_ACTOR_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMIN_RECIPIENT_ID = 'd0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0';
const SYSTEM_ACTOR_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const DEFAULT_WORKSPACE_ACTORS = [
  {
    id: RECIPIENT_ID,
    display_name: 'Actor One',
    email: 'actor-one@example.com',
    actor_type: 'internal_member' as const,
  },
  {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    display_name: 'Actor Two',
    email: 'actor-two@example.com',
    actor_type: 'internal_member' as const,
  },
  {
    id: SELF_ACTOR_ID,
    display_name: 'Admin One',
    email: 'admin-one@example.com',
    actor_type: 'internal_member' as const,
  },
];
const SYSTEM_ACTOR = {
  id: SYSTEM_ACTOR_ID,
  display_name: '검증 리포터',
  email: 'system-report@example.com',
  actor_type: 'system' as const,
};
const CREATED_GRANT_ID = '44444444-4444-4444-8444-444444444444';
const SECOND_CREATED_GRANT_ID = '55555555-5555-4555-8555-555555555555';
const THIRD_CREATED_GRANT_ID = '88888888-8888-4888-8888-888888888888';
const FOURTH_CREATED_GRANT_ID = '99999999-9999-4999-8999-999999999999';
const REVIEW_REQUEST_ID = '66666666-6666-4666-8666-666666666666';
const SECOND_DENY_ID = '77777777-7777-4777-8777-777777777777';

const DEFAULT_GRANT_CANDIDATE = {
  capability: 'finding.manage',
  managed_system_id: MANAGED_SYSTEM_ID,
  governance_required: false,
  preflight: { state: 'available' },
} as const;

function grantOptionsFor(
  actorId: string,
  overrides: {
    selfPolicy?: 'allowed' | 'forbidden';
    selfApprovalRequired?: boolean;
    candidates?: unknown[];
    roleLevel?: 'admin' | 'developer' | 'user';
  } = {},
) {
  const actorName =
    actorId === RECIPIENT_ID
      ? 'Actor One'
      : actorId === SELF_ACTOR_ID
        ? 'Admin One'
        : actorId === ADMIN_RECIPIENT_ID
          ? 'Admin Two'
          : actorId === SYSTEM_ACTOR_ID
            ? '검증 리포터'
            : 'Actor Two';
  return permissionGrantOptionsSchema.parse({
    recipient: {
      id: actorId,
      display_name: actorName,
      role_level: overrides.roleLevel ?? (actorId === SELF_ACTOR_ID ? 'admin' : 'user'),
    },
    self_policy: overrides.selfPolicy ?? 'allowed',
    self_approval_required: overrides.selfApprovalRequired ?? actorId === SELF_ACTOR_ID,
    candidates: overrides.candidates ?? [
      DEFAULT_GRANT_CANDIDATE,
      {
        capability: 'workspace.admin',
        managed_system_id: null,
        governance_required: true,
        preflight: { state: 'available' },
      },
    ],
  });
}

type DirectGrantFailure = {
  status: 409 | 500;
  code:
    | 'conflict.permission_request_duplicate'
    | 'conflict.capability_already_denied'
    | 'internal.unexpected';
  message?: string;
  detail?: Record<string, unknown>;
};

const GRANTS = [
  permissionGrantAdminItemSchema.parse({
    id: GRANT_ID,
    actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    capability: 'voc.triage',
    managed_system_id: MANAGED_SYSTEM_ID,
    granted_by_actor_id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    granted_at: '2026-07-17T00:00:00.000Z',
    expires_at: '2026-12-31T23:59:59.000Z',
  }),
  permissionGrantAdminItemSchema.parse({
    id: SECOND_GRANT_ID,
    actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    capability: 'workspace.admin',
    managed_system_id: null,
    granted_by_actor_id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    granted_at: '2026-07-16T00:00:00.000Z',
    expires_at: null,
  }),
];

const EXPIRED_MATCHING_GRANT = permissionGrantAdminItemSchema.parse({
  id: '99999999-7777-4777-8777-999999999999',
  actor_id: RECIPIENT_ID,
  capability: 'finding.manage',
  managed_system_id: MANAGED_SYSTEM_ID,
  granted_by_actor_id: SELF_ACTOR_ID,
  granted_at: '2026-01-15T00:00:00.000Z',
  expires_at: '2026-07-31T23:59:59.000Z',
});

const DENIES = [
  permissionDenyAdminItemSchema.parse({
    id: DENY_ID,
    actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    capability: 'finding.manage',
    managed_system_id: null,
    reason: '승인되지 않은 외부 공유를 차단합니다.',
    created_by_actor_id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    created_at: '2026-07-15T00:00:00.000Z',
  }),
];

interface CapturedApiRequest {
  method: string;
  path: string;
  body: unknown;
  idempotencyKey: string | undefined;
}

function installApi(
  options: {
    deferLists?: boolean;
    deferRevoke?: boolean;
    deferGrantRefetch?: boolean;
    deferDirectGrant?: boolean;
    deferGrantOptionsFor?: string[];
    listError?: 'grants' | 'denies';
    keepRevokedItem?: boolean;
    initialGrants?: typeof GRANTS;
    grantOptionsByActor?: Record<string, ReturnType<typeof grantOptionsFor>>;
    directGrantErrors?: Array<DirectGrantFailure | null>;
    revokeError?: {
      status: 404 | 409;
      code: 'conflict.permission_not_active' | 'not_found.record';
    };
  } = {},
) {
  const grants = [...(options.initialGrants ?? GRANTS)];
  const denies = [...DENIES];
  const requests: CapturedApiRequest[] = [];
  let grantListCalls = 0;
  let adminAllowed = true;
  const listFailures: { grants?: Error; denies?: Error } = {};
  let grantOptionsFailure: Error | undefined;
  let grantOptionsFailureActorId: string | undefined;
  let directGrantCalls = 0;
  let resolveGrants: (() => void) | undefined;
  let resolveDenies: (() => void) | undefined;
  const grantWaiter = new Promise<void>((resolve) => {
    resolveGrants = resolve;
  });
  const denyWaiter = new Promise<void>((resolve) => {
    resolveDenies = resolve;
  });
  let resolveRevoke: (() => void) | undefined;
  const revokeWaiter = new Promise<void>((resolve) => {
    resolveRevoke = resolve;
  });
  let resolveGrantRefetch: (() => void) | undefined;
  const grantRefetchWaiter = new Promise<void>((resolve) => {
    resolveGrantRefetch = resolve;
  });
  let resolveDirectGrant: (() => void) | undefined;
  const directGrantWaiter = new Promise<void>((resolve) => {
    resolveDirectGrant = resolve;
  });
  let resolveGrantOptions: (() => void) | undefined;
  const grantOptionsWaiter = new Promise<void>((resolve) => {
    resolveGrantOptions = resolve;
  });

  fetchManagedSystemsMock.mockResolvedValue({
    items: [{ id: MANAGED_SYSTEM_ID, name: 'Payments' }],
  });
  useMeMock.mockReturnValue({ data: { actor: { id: SELF_ACTOR_ID } } });
  useWorkspaceSettingsMock.mockReturnValue({ data: undefined });
  let nextAdminCheck: Promise<void> | undefined;
  let nextGrantOptionsWait: Promise<void> | undefined;
  const grantOptionsOverrides: Record<string, ReturnType<typeof grantOptionsFor>> = {
    ...(options.grantOptionsByActor ?? {}),
  };
  apiRequestMock.mockReset();
  apiRequestMock.mockImplementation(
    async (
      method: string,
      path: string,
      parser: { parse: (value: unknown) => unknown },
      requestOptions?: { body?: unknown; idempotencyKey?: string },
    ) => {
      requests.push({
        method,
        path,
        body: requestOptions?.body,
        idempotencyKey: requestOptions?.idempotencyKey,
      });

      if (method === 'GET' && path === '/me/permissions/check?capability=workspace.admin') {
        const wait = nextAdminCheck;
        nextAdminCheck = undefined;
        await wait;
        return { data: { state: adminAllowed ? 'approved' : 'blocked_non_requestable', decision: { allow: adminAllowed } } };
      }

      if (method === 'GET' && path === '/permissions/grants') {
        grantListCalls += 1;
        if (listFailures.grants) throw listFailures.grants;
        if (options.listError === 'grants') {
          throw new Error('grant list unavailable');
        }
        const snapshot =
          options.deferGrantRefetch && grantListCalls > 1
            ? [...(options.initialGrants ?? GRANTS)]
            : [...grants];
        if (options.deferLists) await grantWaiter;
        if (options.deferGrantRefetch && grantListCalls > 1) await grantRefetchWaiter;
        return {
          data: parser.parse(listPermissionGrantsResponseSchema.parse({ items: snapshot })),
        };
      }
      if (method === 'GET' && path === '/permissions/denies') {
        if (listFailures.denies) throw listFailures.denies;
        if (options.listError === 'denies') {
          throw new Error('deny list unavailable');
        }
        if (options.deferLists) await denyWaiter;
        return {
          data: parser.parse(listPermissionDeniesResponseSchema.parse({ items: denies })),
        };
      }

      if (method === 'GET' && path.startsWith('/permissions/grant-options?')) {
        const actorId = new URLSearchParams(path.slice(path.indexOf('?') + 1)).get('actor_id');
        if (!actorId) throw new Error('Grant options request did not include actor_id');
        const nextWait = nextGrantOptionsWait;
        if (nextWait) {
          nextGrantOptionsWait = undefined;
          await nextWait;
        }
        if (options.deferGrantOptionsFor?.includes(actorId)) await grantOptionsWaiter;
        if (grantOptionsFailure && (grantOptionsFailureActorId === undefined || grantOptionsFailureActorId === actorId)) {
          throw grantOptionsFailure;
        }
        const grantOptions = grantOptionsOverrides[actorId] ?? grantOptionsFor(actorId);
        return { data: await parseWith(parser, permissionGrantOptionsSchema.parse(grantOptions)) };
      }

      const revokeMatch = path.match(/^\/permissions\/(grants|denies)\/([^/]+)\/revoke$/);
      if (method === 'POST' && revokeMatch) {
        const [, kind, id] = revokeMatch;
        const body = revokePermissionBodySchema.parse(requestOptions?.body);
        if (options.revokeError) {
          throw new ApiError(options.revokeError.status, {
            code: options.revokeError.code,
            message: 'permission is not active',
          });
        }
        if (options.deferRevoke) await revokeWaiter;
        if (!options.keepRevokedItem) {
          if (kind === 'grants') {
            const index = grants.findIndex((grant) => grant.id === id);
            if (index >= 0) grants.splice(index, 1);
          } else {
            const index = denies.findIndex((deny) => deny.id === id);
            if (index >= 0) denies.splice(index, 1);
          }
        }
        return {
          data: parser.parse(
            revokePermissionResultSchema.parse({
              id,
              revoked_at: '2026-07-18T00:00:00.000Z',
            }),
          ),
          body,
        };
      }

      if (method === 'POST' && path === '/permissions/grants/batch') {
        const body = directPermissionGrantBatchSchema.parse(requestOptions?.body);
        const failure = options.directGrantErrors?.[directGrantCalls++];
        if (failure) throw new ApiError(failure.status, { code: failure.code, message: 'batch rejected', ...(failure.detail ? { detail: failure.detail } : {}) });
        const items = body.items.map((item, index) => permissionGrantAdminItemSchema.parse({
          id: [CREATED_GRANT_ID, SECOND_CREATED_GRANT_ID][index], actor_id: body.actor_id,
          capability: item.capability, managed_system_id: item.managed_system_id ?? null,
          granted_by_actor_id: SELF_ACTOR_ID, granted_at: '2026-07-18T00:00:00.000Z', expires_at: body.expires_at ?? null,
        }));
        grants.unshift(...items);
        return { data: parser.parse({ batch_id: THIRD_CREATED_GRANT_ID, items }) };
      }
      if (method === 'POST' && path === '/permissions/grants') {
        const body = directPermissionGrantSchema.parse(requestOptions?.body);
        const callIndex = directGrantCalls;
        directGrantCalls += 1;
        if (options.deferDirectGrant && callIndex === 0) await directGrantWaiter;
        const failure = options.directGrantErrors?.[callIndex];
        if (failure) {
          throw new ApiError(failure.status, {
            code: failure.code,
            message: failure.message ?? 'direct grant failed',
            ...(failure.detail ? { detail: failure.detail } : {}),
          });
        }
        const item = permissionGrantAdminItemSchema.parse({
          id: [
            CREATED_GRANT_ID,
            SECOND_CREATED_GRANT_ID,
            THIRD_CREATED_GRANT_ID,
            FOURTH_CREATED_GRANT_ID,
          ][callIndex],
          actor_id: body.actor_id,
          capability: body.capability,
          managed_system_id: body.managed_system_id ?? null,
          granted_by_actor_id: SELF_ACTOR_ID,
          granted_at: '2026-07-18T00:00:00.000Z',
          expires_at: body.expires_at ?? null,
        });
        grants.unshift(item);
        return { data: parser.parse(item) };
      }

      throw new Error(`Unexpected API request ${method} ${path}`);
    },
  );

  return {
    requests,
    holdAdminCheck() {
      let release!: () => void;
      nextAdminCheck = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
    setAdminAllowed(allowed: boolean) { adminAllowed = allowed; },
    failList(kind: 'grants' | 'denies', error: Error | undefined) {
      if (error) listFailures[kind] = error;
      else delete listFailures[kind];
    },
    failGrantOptions(error: Error | undefined, actorId?: string) {
      grantOptionsFailure = error;
      grantOptionsFailureActorId = error ? actorId : undefined;
    },
    holdNextGrantOptions() {
      let release!: () => void;
      nextGrantOptionsWait = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
    setGrantOptions(actorId: string, grantOptions: ReturnType<typeof grantOptionsFor>) {
      grantOptionsOverrides[actorId] = grantOptions;
    },
    releaseLists() {
      resolveGrants?.();
      resolveDenies?.();
    },
    releaseRevoke() {
      resolveRevoke?.();
    },
    releaseGrantRefetch() {
      resolveGrantRefetch?.();
    },
    releaseDirectGrant() {
      resolveDirectGrant?.();
    },
    releaseGrantOptions() {
      resolveGrantOptions?.();
    },
  };
}

function grantPosts(api: { requests: CapturedApiRequest[] }) {
  return api.requests.filter(
    (request) => request.method === 'POST' && request.path === '/permissions/grants',
  );
}

function triagePrerequisiteCandidate(state: 'missing' | 'held' | 'denied') {
  return {
    capability: 'voc.triage' as const,
    managed_system_id: MANAGED_SYSTEM_ID,
    governance_required: false,
    preflight: { state: 'available' as const },
    prerequisites: [
      {
        capability: 'voc.read' as const,
        managed_system_id: MANAGED_SYSTEM_ID,
        state,
      },
    ],
  };
}

function readGrantCandidate(
  preflight:
    | { state: 'available' }
    | { state: 'request_review'; request_id: string; review_route: string }
    | { state: 'deny_lift'; deny_ids: string[]; lift_route: string },
) {
  return {
    capability: 'voc.read' as const,
    managed_system_id: MANAGED_SYSTEM_ID,
    governance_required: false,
    preflight,
  };
}

function renderScreen(
  initialPath = '/admin/permissions/grants',
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  sibling: React.ReactNode = null,
) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/permissions/grants',
    validateSearch: (raw) => permissionGrantsSearchSchema.parse(raw),
    component: PermissionGrantsScreen,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      {sibling}
    </QueryClientProvider>,
  );
  return { router, queryClient, unmount: view.unmount };
}

async function openDirectGrantDialog() {
  fireEvent.click(await screen.findByRole('button', { name: '권한 부여' }));
  return screen.findByRole('dialog', { name: '권한 부여' });
}

async function openDirectGrantDialogWithUser(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '권한 부여' }));
  return screen.findByRole('dialog', { name: '권한 부여' });
}

async function chooseSelectOption(label: string, optionName: string | RegExp) {
  if (label === '부여 권한 및 범위') { fireEvent.click(await screen.findByRole('checkbox', { name: optionName })); return; }
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

async function selectDirectGrantTargetAndScope(
  actorName = 'Actor One',
  scopeName: string | RegExp = /Finding 관리.*Payments/,
) {
  await chooseSelectOption('대상자', new RegExp(`^${actorName}`));
  await waitFor(() =>
    expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent(actorName),
  );
  // #1895: a negative margin pushed the line out of the scrolling fields section, which clipped its top half.
  expect(screen.getByTestId('direct-grant-recipient').className).not.toMatch(/(^|\s)-m[tby]?-/);
  await chooseSelectOption('부여 권한 및 범위', scopeName);
}

async function chooseSelectOptionWithUser(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  downArrows = 0,
) {
  screen.getByRole('combobox', { name: label }).focus();
  await user.keyboard(`{Enter}${'{ArrowDown}'.repeat(downArrows)}{Enter}`);
}

async function selectDirectGrantTargetAndScopeWithUser(
  user: ReturnType<typeof userEvent.setup>,
  actorName = 'Actor One',
  scopeName: string | RegExp = /Finding 관리.*Payments/,
) {
  await chooseSelectOptionWithUser(user, '대상자', actorName === 'Admin One' ? 2 : 0);
  await waitFor(() =>
    expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent(actorName),
  );
  await user.click(await screen.findByRole('checkbox', { name: scopeName }));
}

/** The screen judges a grant's expiry against `Date.now()`; fixtures use fixed dates, so every test runs on this pinned day (#1885). Only `Date` is faked, timers stay real. */
const PINNED_NOW = new Date('2026-11-13T00:00:00.000Z');

describe('/admin/permissions/grants screen', () => {
  test('adds the missing read prerequisite through the explicit selection action', async () => {
    const api = installApi({ initialGrants: [], grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
      candidates: [triagePrerequisiteCandidate('missing'), readGrantCandidate({ state: 'available' })],
    }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    fireEvent.click(within(dialog).getByRole('button', { name: '읽기 권한도 선택' }));
    expect(within(dialog).getByRole('checkbox', { name: /VOC 조회.*Payments/ })).toBeChecked();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Read and triage' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(api.requests.find(r => r.path === '/permissions/grants/batch')).toBeDefined());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'VOC 조회 권한도 부여' })).not.toBeInTheDocument();
  });
  test('blocks the entire selection when its second candidate needs review', async () => {
    const route = `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`;
    installApi({ initialGrants: [], grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
      candidates: [DEFAULT_GRANT_CANDIDATE, readGrantCandidate({ state: 'request_review', request_id: REVIEW_REQUEST_ID, review_route: route })],
    }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /VOC 조회.*Payments/ }));
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Needs review' } });
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    expect(within(dialog).getByText('진행 중인 권한 요청을 먼저 검토해야 합니다.').parentElement).toHaveTextContent(/^VOC 조회 · Payments:/);
    expect(within(dialog).getByRole('link', { name: '요청 검토 보기' })).toHaveAttribute('href', route);
  });
  test('blocks 51 grants visibly and enables submit after reducing the selection to 50', async () => {
    installApi({ initialGrants: [], grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
      candidates: Array.from({ length: 51 }, (_, index) => ({ ...DEFAULT_GRANT_CANDIDATE, managed_system_id: `cccccccc-cccc-4ccc-8ccc-${(index + 1).toString(16).padStart(12, '0')}` })),
    }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'VOC·Finding·Task 모두 선택' }));
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Many grants' } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('한 번에 50개까지');
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    fireEvent.click(within(dialog).getAllByRole('checkbox', { name: /Finding 관리.*시스템/ })[0] as HTMLElement);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeEnabled();
  });
  test('names why «권한 부여» is disabled, one step at a time (#2574)', async () => {
    installApi({});
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    const submit = await within(dialog).findByTestId('direct-grant-submit');
    await waitFor(() => expect(submit).toHaveAccessibleDescription('부여할 권한과 범위를 선택하세요.'));
    expect(submit).toBeDisabled();
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ }));
    expect(submit).toHaveAccessibleDescription('사유를 입력하세요.');
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Grant reason' } });
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAccessibleDescription();
  });
  test('sends two selected candidates to the batch endpoint with one reason', async () => {
    const api = installApi({ grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
      candidates: [DEFAULT_GRANT_CANDIDATE, { capability: 'voc.read', managed_system_id: MANAGED_SYSTEM_ID, governance_required: false, preflight: { state: 'available' } }],
    }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /VOC 조회.*Payments/ }));
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Batch reason' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(api.requests.find(r => r.path === '/permissions/grants/batch')).toBeDefined());
    expect(api.requests.find(r => r.path === '/permissions/grants/batch')?.body).toEqual({ actor_id: RECIPIENT_ID, items: [
      { capability: 'finding.manage', managed_system_id: MANAGED_SYSTEM_ID },
      { capability: 'voc.read', managed_system_id: MANAGED_SYSTEM_ID },
    ], reason: 'Batch reason' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith('권한 2개를 부여했습니다.');
  });
  test('identifies a rejected batch row, preserves the draft and retries one row on the single endpoint', async () => {
    const api = installApi({ directGrantErrors: [{ status: 409, code: 'conflict.permission_request_duplicate', detail: { item_index: 1 } }],
      grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, { candidates: [DEFAULT_GRANT_CANDIDATE, {
        capability: 'voc.read', managed_system_id: MANAGED_SYSTEM_ID, governance_required: false, preflight: { state: 'available' },
      }] }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ }));
    const rejected = within(dialog).getByRole('checkbox', { name: /VOC 조회.*Payments/ });
    fireEvent.click(rejected);
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Keep my draft' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    expect(await within(dialog).findByText('거절됨')).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/^VOC 조회 · Payments:/);
    expect(rejected).toBeChecked();
    expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue('Keep my draft');
    fireEvent.click(rejected);
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(api.requests.find(r => r.method === 'POST' && r.path === '/permissions/grants')).toBeDefined());
  });
  test.each([
    { code: 'conflict.permission_request_duplicate', detail: { item_index: 1, request_id: REVIEW_REQUEST_ID, review_route: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}` },
      link: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`, linkName: /요청 검토/ },
    { code: 'conflict.capability_already_denied', detail: { item_index: 1, deny_ids: [SECOND_DENY_ID], lift_route: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}` },
      link: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}`, linkName: /차단 해제/ },
  ] as const)('keeps the recovery link beside a batch row refused with $code (#2420 review C1)', async ({ code, detail, link, linkName }) => {
    installApi({ directGrantErrors: [{ status: 409, code, detail }],
      grantOptionsByActor: { [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, { candidates: [DEFAULT_GRANT_CANDIDATE, {
        capability: 'voc.read', managed_system_id: MANAGED_SYSTEM_ID, governance_required: false, preflight: { state: 'available' },
      }] }) } });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /VOC 조회.*Payments/ }));
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Keep my draft' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    expect(await within(dialog).findByText('거절됨')).toBeInTheDocument();
    const alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent(/^VOC 조회 · Payments:/);
    expect(within(alert).getByRole('link', { name: linkName })).toHaveAttribute('href', link);
  });
  beforeEach(() => {
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    useMeMock.mockReset();
    useWorkspaceSettingsMock.mockReset();
    workspaceActorsMock.actors = null;
    toast.success.mockReset();
    toast.error.mockReset();
  });

  test('runs on the pinned day, so fixed fixture expiry dates never depend on the real clock (#1885)', () => {
    expect(new Date().toISOString()).toBe(PINNED_NOW.toISOString());
    expect(Date.parse('2026-12-31T23:59:59.000Z')).toBeGreaterThan(Date.now());
  });

  test.each([
    {
      tab: 'grants',
      path: '/admin/permissions/grants',
      row: 'Actor One · VOC 분류',
      scope: 'Payments',
      detailField: '부여자',
    },
    {
      tab: 'denies',
      path: `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`,
      row: 'Actor Two · Finding 관리',
      scope: '전체',
      detailField: '차단 사유',
    },
  ])(
    'renders schema-parsed $tab rows and detail fields',
    async ({ tab, path, row, scope, detailField }) => {
      installApi();
      renderScreen(path);

      const list = await screen.findByTestId('permission-grants-list');
      expect(within(list).getByRole('button', { name: new RegExp(row) })).toBeInTheDocument();
      expect(within(list).getByText(scope, { exact: true })).toBeInTheDocument();
      expect(screen.getByTestId('permission-grants-detail-panel')).toHaveTextContent(detailField);
      const detail = within(screen.getByTestId('permission-grants-detail-panel'));
      expect(detail.getByText(tab === 'grants' ? '부여 정보' : '차단 정보')).toBeInTheDocument();
      expect(detail.getByText('처리')).toBeInTheDocument();
      expect(fieldRows(screen.getByTestId('permission-grants-detail-panel'))).toEqual(tab === 'grants'
        ? [
          pairRow('대상자'),
          pairRow('권한'),
          pairRow('범위'),
          pairRow('부여자'),
          pairRow('부여일'),
          pairRow('만료'),
          pairRow('ID'),
        ]
        : [
          pairRow('대상자'),
          pairRow('권한'),
          pairRow('범위'),
          pairRow('차단자'),
          pairRow('차단일'),
          wideRow('차단 사유'),
          pairRow('ID'),
        ]);
      expect(screen.getByRole('tab', { name: tab === 'grants' ? /권한/ : /차단/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    },
  );

  test.each(['grants', 'denies'] as const)('closes %s actions during a failed list read and keeps the reason', async (tab) => {
    installApi();
    const id = tab === 'grants' ? GRANT_ID : DENY_ID;
    const key = tab === 'grants' ? permissionGrantsListKey : permissionDeniesListKey;
    const { queryClient } = renderScreen(`/admin/permissions/grants?selected=${id}${tab === 'denies' ? '&tab=denies' : ''}`);
    const panel = await screen.findByTestId('permission-grants-detail-panel');
    const reason = within(panel).getByRole('textbox');
    fireEvent.change(reason, { target: { value: 'Draft reason' } });
    const submit = within(panel).getByTestId('permission-grants-submit');
    expect(submit).toBeEnabled();

    const original = apiRequestMock.getMockImplementation();
    apiRequestMock.mockImplementation(async (...args) => {
      if (args[0] === 'GET' && args[1] === `/permissions/${tab}`) {
        throw new ApiError(503, { code: 'internal.unexpected', message: 'unavailable' });
      }
      return original?.(...args);
    });
    await act(() => queryClient.invalidateQueries({ queryKey: key }));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(reason).toHaveValue('Draft reason');

    if (!original) throw new Error('Expected the installed API mock');
    apiRequestMock.mockImplementation(original);
    await act(() => queryClient.invalidateQueries({ queryKey: key }));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  test('batch revoke does not send a decision from a failed list read', async () => {
    installApi();
    const { queryClient } = renderScreen();
    await screen.findByTestId('permission-grants-detail-panel');
    const { result } = renderHook(() => useBatchRevokePermission(vi.fn(), 2000), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });
    expect(result.current.canSend(GRANT_ID)).toBeNull();
    const request = result.current.prepare(GRANT_ID, 'Batch reason');
    const original = apiRequestMock.getMockImplementation();
    apiRequestMock.mockImplementation(async (...args) => {
      if (args[0] === 'GET' && args[1] === '/permissions/grants') {
        throw new ApiError(503, { code: 'internal.unexpected', message: 'unavailable' });
      }
      return original?.(...args);
    });
    await act(() => queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }));
    expect(result.current.canSend(GRANT_ID)).not.toBeNull();
    const answer = await result.current.send(request, { signal: new AbortController().signal, confirmingUnknown: false });
    expect(answer.kind).toBe('refused');
    expect(apiRequestMock.mock.calls.some(([method, path]) => method === 'POST' && path.includes('/revoke'))).toBe(false);
  });

  test('keeps counts unknown while loading and shows them after both lists succeed', async () => {
    const api = installApi({ deferLists: true });
    renderScreen();

    const grantsTab = await screen.findByRole('tab', { name: '권한' });
    const deniesTab = screen.getByRole('tab', { name: /^차단/ });
    expect(grantsTab).not.toHaveTextContent('0');
    expect(deniesTab).not.toHaveTextContent('0');

    api.releaseLists();
    await screen.findByRole('tab', { name: /^권한\s*,\s*2$/ });
    expect(screen.getByRole('tab', { name: /^차단\s*,\s*1$/ })).toBeInTheDocument();
  });

  test('stands the loading state, the rows, the empty and the failed list on the card (#4694)', async () => {
    // A card has no role, so its own shadow marks it.
    const card = (element: HTMLElement) => element.closest('.elevation-panel');
    const api = installApi({ deferLists: true });
    renderScreen();
    const shared = card(await screen.findByText('활성 권한을 불러오는 중입니다.'));
    expect(shared).not.toBeNull();
    api.releaseLists();
    expect(card(await screen.findByRole('button', { name: /Actor One/ }))).toBe(shared);
    cleanup();

    installApi({ initialGrants: [] });
    renderScreen();
    expect(card(await screen.findByText('표시할 항목이 없습니다.'))).not.toBeNull();
    cleanup();

    installApi({ listError: 'grants' });
    renderScreen();
    expect(card(await screen.findByText('활성 권한을 불러오지 못했습니다.'))).not.toBeNull();
  });

  test('keeps the failed list count unknown', async () => {
    installApi({ listError: 'grants' });
    renderScreen();

    await screen.findByText('활성 권한을 불러오지 못했습니다.');
    expect(screen.getByRole('tab', { name: '권한' })).not.toHaveTextContent('0');
    expect(screen.getByRole('tab', { name: /^차단\s*,\s*1$/ })).toBeInTheDocument();
  });

  test.each([
    { tab: 'grants', id: SECOND_GRANT_ID, row: /Actor Two · 관리자 권한/, action: '권한 취소' },
    { tab: 'denies', id: DENY_ID, row: /Actor Two/, action: '차단 해제' },
  ] as const)(
    'a 403 refresh of $tab hides rows, detail and the grant action until an authorized read succeeds (#3323)',
    async ({ tab, id, row, action }) => {
      const api = installApi();
      const key = tab === 'grants' ? permissionGrantsListKey : permissionDeniesListKey;
      const { queryClient } = renderScreen(
        `/admin/permissions/grants?${tab === 'denies' ? 'tab=denies&' : ''}selected=${id}`,
      );
      const list = await screen.findByTestId('permission-grants-list');
      await within(list).findByRole('button', { name: row });
      expect(await screen.findByRole('button', { name: action })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: ADMIN_PERMISSIONS_COPY.directGrant.action }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();

      api.setAdminAllowed(false);
      api.failList(tab, new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      await act(() => queryClient.refetchQueries({ queryKey: key }));

      await waitFor(() =>
        expect(within(list).queryByRole('button', { name: row })).not.toBeInTheDocument(),
      );
      expect(screen.getByText(ADMIN_PERMISSIONS_COPY.denied)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: ADMIN_PERMISSIONS_COPY.directGrant.action })).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      // An ordinary failure afterwards keeps the denial: rows, detail and the action stay hidden.
      api.failList(tab, new Error('list unavailable'));
      await act(() => queryClient.refetchQueries({ queryKey: key }));

      expect(queryClient.getQueryState(key)?.error?.message).toBe('list unavailable');
      expect(screen.getByText(ADMIN_PERMISSIONS_COPY.denied)).toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: row })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: ADMIN_PERMISSIONS_COPY.directGrant.action })).not.toBeInTheDocument();

      // An authorized read restores the list and the action; the closed dialog stays closed.
      api.setAdminAllowed(true);
      api.failList(tab, undefined);
      await act(() => queryClient.refetchQueries({ predicate: q => q.queryKey[0] === 'permission-check' || q.queryKey[0] === key[0] }));

      expect(await within(list).findByRole('button', { name: row })).toBeInTheDocument();
      expect(screen.queryByText(ADMIN_PERMISSIONS_COPY.denied)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: ADMIN_PERMISSIONS_COPY.directGrant.action })).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    },
  );

  test('a sibling 403 closes the admin view and fences a grant acknowledgement while the fresh check is held', async () => {
    const api = installApi({ deferDirectGrant: true });
    const { queryClient } = renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two/ });
    expect(screen.getByRole('button', { name: '차단 해제' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^차단\s*,\s*1$/ })).toBeInTheDocument();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Held acknowledgement' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));

    const release = api.holdAdminCheck();
    try {
      api.setAdminAllowed(false);
      api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));
      await waitFor(() => {
        expect(within(list).queryByRole('button', { name: /Actor Two/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '차단 해제' })).not.toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: /^차단\s*,\s*1$/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: '권한 부여' })).not.toBeInTheDocument();
      });

      api.failList('grants', undefined);
      await act(async () => api.releaseDirectGrant());
      await waitFor(() => {
        expect(queryClient.isMutating()).toBe(0);
        expect(queryClient.isFetching({ queryKey: permissionGrantsListKey })).toBe(0);
      });
      expect(queryClient.getQueryData<typeof GRANTS>(permissionGrantsListKey)?.some(grant => grant.id === CREATED_GRANT_ID)).not.toBe(true);
    } finally {
      await act(async () => release());
    }
  });

  test('a grant acknowledgement from before a denial cannot select its row after rapid reapproval', async () => {
    const api = installApi({ deferDirectGrant: true });
    const { queryClient, router } = renderScreen(`/admin/permissions/grants?selected=${GRANT_ID}`);
    await screen.findByTestId('permission-grants-detail-panel');
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), { target: { value: 'Earlier grant' } });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));

    const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
    const approval = queryClient.getQueryData(adminKey);
    await act(async () => {
      queryClient.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
      queryClient.setQueryData(adminKey, approval);
      api.releaseDirectGrant();
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(router.state.location.search).toEqual({ selected: GRANT_ID });
  });

  test('a deny lift acknowledgement from before a denial cannot clear the selection after rapid reapproval', async () => {
    const api = installApi({ deferRevoke: true });
    const { queryClient, router } = renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);
    const detail = await screen.findByTestId('permission-grants-detail-panel');
    fireEvent.change(within(detail).getByLabelText('사유 · 필수'), { target: { value: 'Earlier deny lift' } });
    fireEvent.click(within(detail).getByRole('button', { name: '차단 해제' }));
    await waitFor(() => expect(api.requests.some(request => request.path === `/permissions/denies/${DENY_ID}/revoke`)).toBe(true));

    const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
    const approval = queryClient.getQueryData(adminKey);
    const currentDenies = queryClient.getQueryData(permissionDeniesListKey);
    await act(async () => {
      queryClient.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
      queryClient.setQueryData(adminKey, approval);
      queryClient.setQueryData(permissionDeniesListKey, currentDenies);
    });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: permissionDeniesListKey })).toBe(0));
    await act(async () => api.releaseRevoke());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(router.state.location.search).toEqual({ tab: 'denies', selected: DENY_ID });
  });

  test.each([
    { tab: 'grants', id: SECOND_GRANT_ID, row: /Actor Two · 관리자 권한/, action: '권한 취소' },
    { tab: 'denies', id: DENY_ID, row: /Actor Two/, action: '차단 해제' },
  ] as const)('retains the selected $tab row and detail after a 500', async ({ tab, id, row, action }) => {
    const api = installApi();
    const key = tab === 'grants' ? permissionGrantsListKey : permissionDeniesListKey;
    const { queryClient } = renderScreen(`/admin/permissions/grants?${tab === 'denies' ? 'tab=denies&' : ''}selected=${id}`);
    const list = await screen.findByTestId('permission-grants-list');
    const selected = await within(list).findByRole('button', { name: row });
    const detail = screen.getByTestId('permission-grants-detail-panel');
    expect(within(detail).getByRole('button', { name: action })).toBeInTheDocument();

    api.failList(tab, new ApiError(500, { code: 'internal.unexpected', message: 'refresh failed' }));
    await act(() => queryClient.refetchQueries({ queryKey: key }));
    await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
    expect(selected).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: action })).toBeInTheDocument();
  });

  test.each([true, false])('recovers only the needed lists on an approval check (confirmed loss: %s)', async confirmLoss => {
    const api = installApi();
    const { queryClient } = renderScreen();
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two · 관리자 권한/ });
    const countReads = (kind: string) => api.requests.filter(request => request.method === 'GET' && request.path === `/permissions/${kind}`).length;
    const siblingReads = countReads('denies');
    const release = api.holdAdminCheck();
    api.setAdminAllowed(!confirmLoss);
    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));
    await waitFor(() => expect(within(list).queryByRole('button', { name: /Actor Two · 관리자 권한/ })).not.toBeInTheDocument());
    api.failList('grants', undefined);
    await act(async () => release());
    if (confirmLoss) {
      await screen.findByText(ADMIN_PERMISSIONS_COPY.denied);
      api.setAdminAllowed(true);
      await act(() => queryClient.refetchQueries({ queryKey: WORKSPACE_ADMIN_CHECK_KEY }));
    }
    await within(list).findByRole('button', { name: /Actor Two · 관리자 권한/ });
    expect(countReads('denies')).toBe(siblingReads + Number(confirmLoss));
  });

  test('a refused grants read shows no cached row or detail while its retry is pending after reapproval', async () => {
    const api = installApi({ deferGrantRefetch: true });
    const { queryClient } = renderScreen(`/admin/permissions/grants?selected=${SECOND_GRANT_ID}`);
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two · 관리자 권한/ });
    await screen.findByTestId('permission-grants-detail-panel');
    const reads = (path: string) => api.requests.filter(request => request.method === 'GET' && request.path === path).length;
    const adminChecks = reads('/me/permissions/check?capability=workspace.admin');

    const releaseAdmin = api.holdAdminCheck();
    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));
    api.failList('grants', undefined);
    await waitFor(() => expect(reads('/me/permissions/check?capability=workspace.admin')).toBeGreaterThan(adminChecks));
    // The admin recheck approves again and starts the one list retry, which the server holds.
    await act(async () => releaseAdmin());
    await waitFor(() => expect(reads('/permissions/grants')).toBe(3));
    await waitFor(() => expect(queryClient.getQueryData(WORKSPACE_ADMIN_CHECK_KEY)).toMatchObject({ state: 'approved' }));
    expect(within(list).queryByRole('button', { name: /Actor Two · 관리자 권한/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-grants-detail-panel')).not.toBeInTheDocument();

    await act(async () => api.releaseGrantRefetch());
    await within(await screen.findByTestId('permission-grants-list')).findByRole('button', { name: /Actor Two · 관리자 권한/ });
  });

  test('rechecks workspace admin once on a list 403 and keeps the sibling list when still approved', async () => {
    const api = installApi();
    const { queryClient } = renderScreen('/admin/permissions/grants?tab=denies');
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two/ });
    const checks = () => api.requests.filter(({ path }) => path === '/me/permissions/check?capability=workspace.admin');
    const before = checks().length;
    const release = api.holdAdminCheck();

    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));

    api.failList('grants', undefined);
    await act(async () => release());
    await within(list).findByRole('button', { name: /Actor Two/ });
    await waitFor(() => expect(checks()).toHaveLength(before + 1));
    expect(within(list).getByRole('button', { name: /Actor Two/ })).toBeInTheDocument();
    expect(within(list).queryByText(ADMIN_PERMISSIONS_COPY.denied)).not.toBeInTheDocument();
  });

  test('uses the danger label token for the grants list denial', async () => {
    const api = installApi();
    api.setAdminAllowed(false);
    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    renderScreen();

    expect(await screen.findByText(ADMIN_PERMISSIONS_COPY.denied)).toHaveClass('text-text-danger-label');
  });

  test('a denial recorded by another grants reader hides cached rows when the console mounts with its read pending (#3323)', async () => {
    const api = installApi({ deferLists: true });
    api.setAdminAllowed(false);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(permissionGrantsListKey, GRANTS);
    queryClient.setQueryData(permissionDeniesListKey, DENIES);
    await expect(
      readAdminList(queryClient, ['permission-requests', 'review'], () =>
        Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' })),
      ),
    ).rejects.toBeInstanceOf(ApiError);

    renderScreen(`/admin/permissions/grants?selected=${SECOND_GRANT_ID}`, queryClient);

    const list = await screen.findByTestId('permission-grants-list');
    expect(await screen.findByText(ADMIN_PERMISSIONS_COPY.denied)).toBeInTheDocument();
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '권한 취소' })).not.toBeInTheDocument();
  });

  test('a grants 403 also hides the loaded denies list when its own refresh fails ordinarily (#3323)', async () => {
    const api = installApi();
    const { queryClient } = renderScreen();
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two · 관리자 권한/ });
    await waitFor(() => expect(queryClient.getQueryState(permissionDeniesListKey)?.status).toBe('success'));

    api.setAdminAllowed(false);
    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    api.failList('denies', new Error('deny list unavailable'));
    await act(() => queryClient.refetchQueries());
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^차단/ }));

    await waitFor(() => expect(screen.getByRole('tab', { name: /^차단/ })).toHaveAttribute('aria-selected', 'true'));
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '차단 해제' })).not.toBeInTheDocument();
    expect(screen.getByText(ADMIN_PERMISSIONS_COPY.denied)).toBeInTheDocument();

    // Access returns and only grants is re-read: the denies rows from before the denial stay gone.
    api.setAdminAllowed(true);
    api.failList('grants', undefined);
    await act(() => queryClient.refetchQueries({ predicate: q => ['permission-check', 'permission-grants'].includes(String(q.queryKey[0])) }));
    await waitFor(() => expect(screen.queryByText(ADMIN_PERMISSIONS_COPY.denied)).not.toBeInTheDocument());
    expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual([ADMIN_PERMISSIONS_COPY.retry]);
    expect(screen.queryByRole('button', { name: '차단 해제' })).not.toBeInTheDocument();
  });

  test('a denies 403 shows only the denial on the grants tab, not a loading message for the reset grants list (#3305 R2 C6)', async () => {
    const api = installApi();
    const { queryClient } = renderScreen();
    const list = await screen.findByTestId('permission-grants-list');
    await within(list).findByRole('button', { name: /Actor Two · 관리자 권한/ });
    await waitFor(() => expect(queryClient.getQueryState(permissionDeniesListKey)?.status).toBe('success'));

    api.setAdminAllowed(false);
    api.failList('denies', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => queryClient.refetchQueries({ queryKey: permissionDeniesListKey }));

    await waitFor(() => expect(screen.getByText(ADMIN_PERMISSIONS_COPY.denied)).toBeInTheDocument());
    expect(queryClient.getQueryState(permissionGrantsListKey)?.fetchStatus).toBe('idle');
    expect(within(list).queryByText(ADMIN_PERMISSIONS_COPY.loading)).not.toBeInTheDocument();
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
  });

  test('selecting a row writes selected to the URL', async () => {
    installApi();
    const { router } = renderScreen();

    const list = await screen.findByTestId('permission-grants-list');
    fireEvent.click(
      within(list).getByRole('button', { name: /Actor Two · 관리자 권한/ }),
    );

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ selected: SECOND_GRANT_ID }),
    );
  });

  test.each([
    { kind: 'grants', id: GRANT_ID, action: '권한 취소' },
    { kind: 'denies', id: DENY_ID, action: '차단 해제' },
  ] as const)(
    '$action requires a reason and posts a validated idempotent command',
    async ({ kind, id, action }) => {
      const user = userEvent.setup();
      const api = installApi({ keepRevokedItem: true });
      const path =
        kind === 'denies'
          ? `/admin/permissions/grants?tab=denies&selected=${id}`
          : `/admin/permissions/grants?selected=${id}`;
      const { router } = renderScreen(path);

      const detail = await screen.findByTestId('permission-grants-detail-panel');
      const submit = within(detail).getByRole('button', { name: action });
      expect(submit).toBeDisabled();
      fireEvent.change(within(detail).getByLabelText('사유 · 필수'), {
        target: { value: '  승인 범위가 변경되었습니다.  ' },
      });
      expect(submit).toBeEnabled();
      await user.click(submit);
      if (kind === 'grants') {
        const confirmation = await screen.findByRole('alertdialog');
        expect(confirmation).toHaveTextContent('대상 Actor One · 시스템 Payments · 권한 VOC 분류 — 취소하면 이 권한으로 하던 작업을 더 이상 할 수 없습니다.');
        expect(api.requests.some((request) => request.method === 'POST' && request.path === `/permissions/${kind}/${id}/revoke`)).toBe(false);
        await user.click(within(confirmation).getByRole('button', { name: '권한 취소' }));
      }

      await waitFor(() =>
        expect(
          api.requests.some(
            (request) =>
              request.method === 'POST' && request.path === `/permissions/${kind}/${id}/revoke`,
          ),
        ).toBe(true),
      );
      const post = api.requests.find((request) => request.method === 'POST');
      expect(revokePermissionBodySchema.parse(post?.body)).toEqual({
        reason: '승인 범위가 변경되었습니다.',
      });
      expect(post?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
      await waitFor(() => expect(router.state.location.search).not.toHaveProperty('selected'));
      await waitFor(() => {
        expect(
          api.requests.filter(
            (request) => request.method === 'GET' && request.path === '/permissions/grants',
          ).length,
        ).toBeGreaterThan(1);
        expect(
          api.requests.filter(
            (request) => request.method === 'GET' && request.path === '/permissions/denies',
          ).length,
        ).toBeGreaterThan(1);
      });
      expect(toast.success).toHaveBeenCalledWith(
        kind === 'grants' ? '권한을 취소했습니다.' : '차단을 해제했습니다.',
      );
    },
  );

  test('revokes a grant only after explicit confirmation and returns focus to its trigger on cancel', async () => {
    const user = userEvent.setup();
    const api = installApi({ keepRevokedItem: true });
    renderScreen(`/admin/permissions/grants?selected=${GRANT_ID}`);

    const detail = await screen.findByTestId('permission-grants-detail-panel');
    await user.type(within(detail).getByLabelText('사유 · 필수'), '사용 범위가 변경되었습니다.');
    const trigger = within(detail).getByRole('button', { name: '권한 취소' });
    await user.click(trigger);
    const confirmation = await screen.findByRole('alertdialog');
    expect(confirmation).toHaveTextContent('대상 Actor One · 시스템 Payments · 권한 VOC 분류 — 취소하면 이 권한으로 하던 작업을 더 이상 할 수 없습니다.');
    expect(api.requests.some((request) => request.method === 'POST' && request.path === `/permissions/grants/${GRANT_ID}/revoke`)).toBe(false);

    await user.click(within(confirmation).getByRole('button', { name: '취소' }));
    expect(api.requests.some((request) => request.method === 'POST' && request.path === `/permissions/grants/${GRANT_ID}/revoke`)).toBe(false);
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '권한 취소' }));
    await waitFor(() => expect(api.requests.some((request) => request.method === 'POST' && request.path === `/permissions/grants/${GRANT_ID}/revoke`)).toBe(true));
  });

  test('names an all-systems grant without repeating the system word or the permission suffix', async () => {
    const user = userEvent.setup();
    installApi({ keepRevokedItem: true });
    renderScreen(`/admin/permissions/grants?selected=${SECOND_GRANT_ID}`);

    const detail = await screen.findByTestId('permission-grants-detail-panel');
    await user.type(within(detail).getByLabelText('사유 · 필수'), '사용 범위가 변경되었습니다.');
    await user.click(within(detail).getByRole('button', { name: '권한 취소' }));
    const confirmation = await screen.findByRole('alertdialog');
    expect(confirmation).toHaveTextContent('대상 Actor Two · 시스템 전체 · 권한 관리자 권한 — 취소하면 이 권한으로 하던 작업을 더 이상 할 수 없습니다.');
    expect(confirmation).not.toHaveTextContent('시스템 시스템');
  });

  test('shows a loading affordance while the revoke command is pending', async () => {
    const user = userEvent.setup();
    const api = installApi({ deferRevoke: true });
    const { router } = renderScreen();

    const detail = await screen.findByTestId('permission-grants-detail-panel');
    fireEvent.change(within(detail).getByLabelText('사유 · 필수'), {
      target: { value: '중복 권한입니다.' },
    });
    const submit = within(detail).getByRole('button', { name: '권한 취소' });
    await user.click(submit);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '권한 취소' }));

    await waitFor(() => {
      expect(submit).toHaveAttribute('aria-busy', 'true');
      expect(submit).toBeDisabled();
    });
    api.releaseRevoke();
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('selected'));
  });

  test.each([
    {
      label: 'a non-active conflict',
      status: 409,
      code: 'conflict.permission_not_active',
      message: '이미 처리되었거나 만료되어 더 이상 활성 상태가 아닙니다.',
    },
    {
      label: 'a missing record',
      status: 404,
      code: 'not_found.record',
      message: '존재하지 않거나 접근할 수 없는 항목입니다.',
    },
  ] as const)(
    'maps $label to the shared error toast and refetches both lists',
    async ({ status, code, message }) => {
      const user = userEvent.setup();
      const api = installApi({ revokeError: { status, code } });
      renderScreen();

      const detail = await screen.findByTestId('permission-grants-detail-panel');
      fireEvent.change(within(detail).getByLabelText('사유 · 필수'), {
        target: { value: '정책 변경' },
      });
      await user.click(within(detail).getByRole('button', { name: '권한 취소' }));
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '권한 취소' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
      await waitFor(() => {
        expect(
          api.requests.filter(
            (request) => request.method === 'GET' && request.path === '/permissions/grants',
          ).length,
        ).toBeGreaterThan(1);
        expect(
          api.requests.filter(
            (request) => request.method === 'GET' && request.path === '/permissions/denies',
          ).length,
        ).toBeGreaterThan(1);
      });
    },
  );

  test('blocks lifting your own deny when workspace policy forbids it', async () => {
    installApi();
    useMeMock.mockReturnValue({ data: { actor: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } } });
    const settings = { permission_self_approval: 'forbidden', survey_anonymity_threshold: 5 };
    useWorkspaceSettingsMock.mockReturnValue({ data: settings });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['workspace-settings'], settings);
    renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`, queryClient);

    const detail = await screen.findByTestId('permission-grants-detail-panel');
    const submit = within(detail).getByRole('button', { name: '차단 해제' });
    fireEvent.change(within(detail).getByLabelText('사유 · 필수'), {
      target: { value: '차단 사유가 해소되었습니다.' },
    });

    expect(submit).toBeDisabled();
    // Named once, under the button it blocks (#2574).
    expect(submit).toHaveAccessibleDescription('관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.');
    expect(within(detail).getAllByText('관리자는 본인에게 걸린 차단도 직접 해제할 수 없습니다.')).toHaveLength(1);
  });

  test('offers the server candidate list and requires explicit governance confirmation', async () => {
    const api = installApi();
    renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope(
      'Actor One',
      /관리자 권한.*전체/,
    );

    expect(within(dialog).getByText(/Role Level은 변경되지 않습니다/)).toBeInTheDocument();
    const submit = within(dialog).getByTestId('direct-grant-submit');
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '플랫폼 운영을 맡깁니다.' },
    });
    expect(submit).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /관리자 권한 부여를 확인/ }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );
    const post = api.requests.find(
      (request) => request.method === 'POST' && request.path === '/permissions/grants',
    );
    expect(directPermissionGrantSchema.parse(post?.body)).toEqual({
      actor_id: RECIPIENT_ID,
      capability: 'workspace.admin',
      reason: '플랫폼 운영을 맡깁니다.',
    });
    expect(post?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
  });

  test('notes an Admin recipient already holds every permission but keeps the grant possible', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [ADMIN_RECIPIENT_ID]: grantOptionsFor(ADMIN_RECIPIENT_ID, { roleLevel: 'admin' }),
      },
    });
    workspaceActorsMock.actors = [
      {
        id: RECIPIENT_ID,
        display_name: 'Actor One',
        email: 'actor-one@example.com',
        actor_type: 'internal_member',
      },
      {
        id: ADMIN_RECIPIENT_ID,
        display_name: 'Admin Two',
        email: 'admin-two@example.com',
        actor_type: 'internal_member',
      },
    ];
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Admin Two/);
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Admin Two'),
    );
    // No target is chosen yet, so there is nothing an Admin could already hold.
    expect(screen.queryByTestId('direct-grant-admin-note')).toBeNull();
    await chooseSelectOption('부여 권한 및 범위', /Finding 관리.*Payments/);
    expect(within(dialog).getByTestId('direct-grant-admin-note')).toHaveTextContent(
      'Admin은 이미 모든 권한을 가지고 있어서 이 부여로 바뀌는 권한은 없습니다.',
    );

    await chooseSelectOption('대상자', /^Actor One/);
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole(
        'button',
        { name: '버리기' },
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Actor One'),
    );
    expect(screen.queryByTestId('direct-grant-admin-note')).toBeNull();

    await chooseSelectOption('대상자', /^Admin Two/);
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Admin Two'),
    );
    // A new recipient starts with no target, so the note waits for one again.
    expect(screen.queryByTestId('direct-grant-admin-note')).toBeNull();

    await chooseSelectOption('부여 권한 및 범위', /Finding 관리.*Payments/);
    expect(within(dialog).getByTestId('direct-grant-admin-note')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '관리자가 확인한 권한을 부여합니다.' },
    });
    const submit = within(dialog).getByTestId('direct-grant-submit');
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );
    const post = api.requests.find(
      (request) => request.method === 'POST' && request.path === '/permissions/grants',
    );
    expect(directPermissionGrantSchema.parse(post?.body)).toEqual({
      actor_id: ADMIN_RECIPIENT_ID,
      capability: 'finding.manage',
      managed_system_id: MANAGED_SYSTEM_ID,
      reason: '관리자가 확인한 권한을 부여합니다.',
    });
  });

  test('does not say an Admin already holds a permission the Admin role does not cover', async () => {
    // workspace.admin and the log-verification decision are `adminModuleBypass: 'none'`: Admin gets nothing for
    // free there, so «이미 모든 권한» would read as "do not grant this to an Admin".
    installApi({
      grantOptionsByActor: {
        [ADMIN_RECIPIENT_ID]: grantOptionsFor(ADMIN_RECIPIENT_ID, { roleLevel: 'admin' }),
      },
    });
    workspaceActorsMock.actors = [
      { id: ADMIN_RECIPIENT_ID, display_name: 'Admin Two', email: 'admin-two@example.com', actor_type: 'internal_member' },
    ];
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Admin Two/);
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Admin Two'),
    );
    await chooseSelectOption('부여 권한 및 범위', /Finding 관리.*Payments/);
    expect(within(dialog).getByTestId('direct-grant-admin-note')).toBeTruthy();

    // Adding a capability the Admin role does not cover withdraws the claim for the whole selection.
    fireEvent.click(await screen.findByRole('checkbox', { name: /관리자 권한.*전체/ }));
    expect(screen.queryByTestId('direct-grant-admin-note')).toBeNull();

    // Only the uncovered capability stays selected.
    fireEvent.click(await screen.findByRole('checkbox', { name: /Finding 관리.*Payments/ }));
    expect(screen.queryByTestId('direct-grant-admin-note')).toBeNull();
  });

  test('blocks malformed expiration drafts from empty and previously valid dates', async () => {
    const api = installApi();
    const user = userEvent.setup();
    renderScreen();

    const dialog = await openDirectGrantDialogWithUser(user);
    await selectDirectGrantTargetAndScopeWithUser(user);
    await user.type(within(dialog).getByLabelText('사유 · 필수'), '권한 만료를 설정합니다.');
    const expiration = within(dialog).getByLabelText('만료일 · 선택');
    const submit = within(dialog).getByTestId('direct-grant-submit');

    await user.type(expiration, '2027-02-30');
    expect(submit).toBeDisabled();
    expect(
      await within(dialog).findByText('날짜를 YYYY-MM-DD 형식으로 입력하세요.'),
    ).toBeInTheDocument();
    expect(expiration).toHaveAttribute('aria-invalid', 'true');
    expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(0);

    await user.clear(expiration);
    await user.type(expiration, '2027-02-28');
    expect(submit).toBeEnabled();
    await user.clear(expiration);
    await user.type(expiration, '2027-02-30');

    expect(submit).toBeDisabled();
    expect(
      await within(dialog).findByText('날짜를 YYYY-MM-DD 형식으로 입력하세요.'),
    ).toBeInTheDocument();
    expect(expiration).toHaveAttribute('aria-invalid', 'true');
    expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(0);

    await user.clear(expiration);
    await user.type(expiration, '2027-02-28');
    await user.click(submit);
    await waitFor(() =>
      expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(1),
    );
    expect(
      directPermissionGrantSchema.parse(
        api.requests.find((request) => request.method === 'POST')?.body,
      ).expires_at,
    ).toBe('2027-02-28T23:59:59.000Z');
  });

  test('keeps a same-recipient draft and retry intent through delayed and failed option refreshes', async () => {
    const api = installApi({
      directGrantErrors: [{ status: 500, code: 'internal.unexpected' }, null],
    });
    const originalImplementation = apiRequestMock.getMockImplementation();
    let optionReads = 0;
    let releaseDelayedOptions: (() => void) | undefined;
    const delayedOptions = new Promise<void>((resolve) => {
      releaseDelayedOptions = resolve;
    });
    apiRequestMock.mockImplementation(async (method, path, parser, requestOptions) => {
      if (method === 'GET' && path.startsWith('/permissions/grant-options?')) {
        optionReads += 1;
        if (optionReads === 2) await delayedOptions;
        if (optionReads === 3) throw new Error('options refresh unavailable');
      }
      if (!originalImplementation) throw new Error('API mock was not installed');
      return originalImplementation(method, path, parser, requestOptions);
    });
    const user = userEvent.setup();
    const { queryClient } = renderScreen();

    const dialog = await openDirectGrantDialogWithUser(user);
    await selectDirectGrantTargetAndScopeWithUser(user);
    const reason = within(dialog).getByLabelText('사유 · 필수');
    const submit = within(dialog).getByTestId('direct-grant-submit');
    await user.type(reason, '같은 대상자의 권한 초안입니다.');
    expect(reason).toHaveFocus();

    let delayedRefresh: Promise<void> | undefined;
    act(() => {
      delayedRefresh = queryClient.invalidateQueries({
        queryKey: ['permission-grant-options', RECIPIENT_ID],
      });
    });
    await waitFor(() => expect(optionReads).toBe(2));
    expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue(
      '같은 대상자의 권한 초안입니다.',
    );
    expect(reason).toHaveFocus();
    expect(submit).toBeDisabled();
    await act(async () => {
      releaseDelayedOptions?.();
      await delayedRefresh;
    });
    await waitFor(() => expect(submit).toBeEnabled());

    await user.click(submit);
    await within(dialog).findByRole('alert');
    const firstPost = api.requests.find((request) => request.method === 'POST');
    expect(firstPost).toBeDefined();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-grant-options', RECIPIENT_ID],
      });
    });
    await waitFor(() => expect(optionReads).toBe(3));
    expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue(
      '같은 대상자의 권한 초안입니다.',
    );
    expect(await within(dialog).findByText('권한 범위를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: '다시 확인' }));
    await waitFor(() =>
      expect(
        within(dialog).queryByText('권한 범위를 불러오지 못했습니다.'),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() =>
      expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(2),
    );
    expect(api.requests.filter((request) => request.method === 'POST')[1]?.idempotencyKey).toBe(
      firstPost?.idempotencyKey,
    );
  });

  test('waits for the grant to appear in a successful list read before revoking it', async () => {
    const api = installApi({ initialGrants: [], deferGrantRefetch: true });
    const user = userEvent.setup();
    const { router, queryClient } = renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);

    const dialog = await openDirectGrantDialogWithUser(user);
    await selectDirectGrantTargetAndScopeWithUser(user);
    await user.type(
      within(dialog).getByLabelText('사유 · 필수'),
      '새 담당자에게 권한을 부여합니다.',
    );
    await user.click(within(dialog).getByTestId('direct-grant-submit'));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ selected: CREATED_GRANT_ID }),
    );
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'GET' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(2),
    );

    const detail = await screen.findByTestId('permission-grants-detail-panel');
    expect(within(detail).getByText('Finding 관리')).toBeInTheDocument();
    await user.type(within(detail).getByLabelText('사유 · 필수'), '중복 부여를 취소합니다.');
    const revoke = within(detail).getByTestId('permission-grants-submit');
    expect(revoke).toBeDisabled();

    await act(async () => api.releaseGrantRefetch());
    await waitFor(() => expect(queryClient.isFetching({ queryKey: permissionGrantsListKey })).toBe(0));
    expect(revoke).toBeDisabled();

    const original = apiRequestMock.getMockImplementation();
    if (!original) throw new Error('Expected the installed API mock');
    const returnedGrant = queryClient.getQueryData<GrantListItem[]>(permissionGrantsListKey)?.[0];
    if (!returnedGrant) throw new Error('Expected the displayed provisional grant');
    const { awaitingListRead: _awaitingListRead, ...confirmed } = returnedGrant;
    apiRequestMock.mockImplementation(async (...args) => {
      if (args[0] === 'GET' && args[1] === '/permissions/grants') return { data: { items: [confirmed] } };
      return original(...args);
    });
    await act(() => queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }));
    await waitFor(() => expect(revoke).toBeEnabled());
    apiRequestMock.mockImplementation(original);

    await user.click(within(detail).getByRole('button', { name: '권한 취소' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '권한 취소' }));
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) =>
            request.method === 'POST' &&
            request.path === `/permissions/grants/${CREATED_GRANT_ID}/revoke`,
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId('permission-grants-list')).queryByRole('button', {
          name: /Actor One · Finding 관리/,
        }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('selected'));
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'GET' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(3),
    );
    expect(
      within(screen.getByTestId('permission-grants-list')).queryByRole('button', {
        name: /Actor One · Finding 관리/,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^권한\s*,\s*0$/ })).toBeInTheDocument();
  });

  test('explains expired-grant reissue in the visible grant form', async () => {
    installApi({ initialGrants: [EXPIRED_MATCHING_GRANT] });
    const user = userEvent.setup();
    renderScreen();

    const dialog = await openDirectGrantDialogWithUser(user);
    await chooseSelectOptionWithUser(user, '대상자');

    expect(
      await within(dialog).findByText(
        '만료된 권한을 다시 부여하면 이전 기록은 유지되고 새 권한 ID가 생성됩니다.',
      ),
    ).toBeInTheDocument();
  });

  test('blocks forbidden self grants even when the options response does not request an envelope', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
          selfPolicy: 'forbidden',
          selfApprovalRequired: false,
          candidates: [DEFAULT_GRANT_CANDIDATE],
        }),
      },
    });
    useMeMock.mockReturnValue({ data: { actor: { id: SELF_ACTOR_ID } } });
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Admin One');
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '정책상 본인에게 부여할 수 없습니다.' },
    });

    // The form notice and the disabled «권한 부여» both name it (#2574).
    expect(within(dialog).getAllByText(/본인에게 직접 권한을 부여할 수 없습니다/)).toHaveLength(2);
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    expect(within(dialog).getByTestId('direct-grant-submit')).toHaveAccessibleDescription(/본인에게 직접 권한을 부여할 수 없습니다/);
    expect(
      api.requests.some(
        (request) => request.method === 'POST' && request.path === '/permissions/grants',
      ),
    ).toBe(false);
  });

  test('sends the self-audit envelope only for an allowed self grant', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
          candidates: [DEFAULT_GRANT_CANDIDATE],
        }),
      },
    });
    useMeMock.mockReturnValue({ data: { actor: { id: SELF_ACTOR_ID } } });
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Admin One');
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '본인 담당 시스템을 지원합니다.' },
    });
    fireEvent.change(within(dialog).getByLabelText('정책 근거 · 필수'), {
      target: { value: '권한 정책 4.3항' },
    });
    fireEvent.change(within(dialog).getByLabelText('동료 검토자 부재 사유 · 필수'), {
      target: { value: '동일 범위의 동료 검토자가 부재합니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );
    const post = api.requests.find(
      (request) => request.method === 'POST' && request.path === '/permissions/grants',
    );
    expect(directPermissionGrantSchema.parse(post?.body)).toEqual({
      actor_id: SELF_ACTOR_ID,
      capability: 'finding.manage',
      managed_system_id: MANAGED_SYSTEM_ID,
      reason: '본인 담당 시스템을 지원합니다.',
      self_approval: {
        policy_citation: '권한 정책 4.3항',
        peer_reviewer_absence: '동일 범위의 동료 검토자가 부재합니다.',
      },
    });
  });

  test('clears governance and self-audit consent when the candidate scope changes', async () => {
    installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
          candidates: [
            {
              capability: 'workspace.admin',
              managed_system_id: null,
              governance_required: true,
              preflight: { state: 'available' },
            },
            DEFAULT_GRANT_CANDIDATE,
          ],
        }),
      },
    });
    useMeMock.mockReturnValue({ data: { actor: { id: SELF_ACTOR_ID } } });
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope(
      'Admin One',
      /관리자 권한.*전체/,
    );
    fireEvent.change(within(dialog).getByLabelText('정책 근거 · 필수'), {
      target: { value: '권한 정책 4.3항' },
    });
    fireEvent.change(within(dialog).getByLabelText('동료 검토자 부재 사유 · 필수'), {
      target: { value: '동료 검토자가 부재합니다.' },
    });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /관리자 권한 부여를 확인/ }));

    await chooseSelectOption('부여 권한 및 범위', /Finding 관리.*Payments/);
    expect(within(dialog).getByLabelText('정책 근거 · 필수')).toHaveValue('');
    expect(within(dialog).getByLabelText('동료 검토자 부재 사유 · 필수')).toHaveValue('');
    expect(
      within(dialog).getByRole('checkbox', { name: /관리자 권한 부여를 확인/ }),
    ).not.toBeChecked();
  });

  test.each([
    {
      name: 'open request',
      preflight: {
        state: 'request_review',
        request_id: REVIEW_REQUEST_ID,
        review_route: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`,
      },
      link: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`,
      linkName: /요청 검토/,
    },
    {
      name: 'overlapping deny',
      preflight: {
        state: 'deny_lift',
        deny_ids: [SECOND_DENY_ID],
        lift_route: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}`,
      },
      link: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}`,
      linkName: /차단 해제/,
    },
  ])(
    'uses the server preflight destination for an $name',
    async ({ preflight, link, linkName }) => {
      installApi({
        grantOptionsByActor: {
          [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
            candidates: [{ ...DEFAULT_GRANT_CANDIDATE, preflight }],
          }),
        },
      });
      renderScreen();

      const dialog = await openDirectGrantDialog();
      await selectDirectGrantTargetAndScope();

      expect(within(dialog).getByRole('link', { name: linkName })).toHaveAttribute('href', link);
      expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    },
  );

  test('closes before following a preflight deny-lift destination and preserves history', async () => {
    installApi({
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            {
              ...DEFAULT_GRANT_CANDIDATE,
              preflight: {
                state: 'deny_lift',
                deny_ids: [DENY_ID],
                lift_route: `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`,
              },
            },
          ],
        }),
      },
    });
    const user = userEvent.setup();
    const { router } = renderScreen(`/admin/permissions/grants?selected=${GRANT_ID}`);

    const dialog = await openDirectGrantDialogWithUser(user);
    await selectDirectGrantTargetAndScopeWithUser(user);
    const link = within(dialog).getByRole('link', { name: /차단 해제/ });
    await user.click(link);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ tab: 'denies', selected: DENY_ID }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    await act(async () => router.history.back());
    await waitFor(() => expect(router.state.location.search).toEqual({ selected: GRANT_ID }));
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
  });

  test.each([
    {
      code: 'conflict.permission_request_duplicate',
      detail: {
        request_id: REVIEW_REQUEST_ID,
        review_route: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`,
      },
      link: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`,
      linkName: /요청 검토/,
    },
    {
      code: 'conflict.capability_already_denied',
      detail: {
        deny_ids: [SECOND_DENY_ID],
        lift_route: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}`,
      },
      link: `/admin/permissions/grants?tab=denies&selected=${SECOND_DENY_ID}`,
      linkName: /차단 해제/,
    },
  ] as const)(
    'retains the draft and exposes the destination when submit discovers $code',
    async ({ code, detail, link, linkName }) => {
      const api = installApi({ directGrantErrors: [{ status: 409, code, detail }] });
      renderScreen();

      const dialog = await openDirectGrantDialog();
      await selectDirectGrantTargetAndScope();
      const reason = within(dialog).getByLabelText('사유 · 필수');
      fireEvent.change(reason, { target: { value: '검토 대상이 뒤늦게 확인되었습니다.' } });
      fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

      expect(await within(dialog).findByRole('link', { name: linkName })).toHaveAttribute(
        'href',
        link,
      );
      expect(reason).toHaveValue('검토 대상이 뒤늦게 확인되었습니다.');
      expect(
        api.requests.filter(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(1);
    },
  );

  test('closes before following a submit-time deny-lift destination', async () => {
    installApi({
      directGrantErrors: [
        {
          status: 409,
          code: 'conflict.capability_already_denied',
          detail: {
            deny_ids: [DENY_ID],
            lift_route: `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`,
          },
        },
      ],
    });
    const user = userEvent.setup();
    const { router } = renderScreen(`/admin/permissions/grants?selected=${GRANT_ID}`);

    const dialog = await openDirectGrantDialogWithUser(user);
    await selectDirectGrantTargetAndScopeWithUser(user);
    await user.type(within(dialog).getByLabelText('사유 · 필수'), '차단을 확인합니다.');
    await user.click(within(dialog).getByTestId('direct-grant-submit'));
    const link = await within(dialog).findByRole('link', { name: /차단 해제/ });
    await user.click(link);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ tab: 'denies', selected: DENY_ID }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    await act(async () => router.history.back());
    await waitFor(() => expect(router.state.location.search).toEqual({ selected: GRANT_ID }));
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
  });

  test.each([
    { name: 'populated', initialGrants: GRANTS },
    { name: 'empty', initialGrants: [] },
    { name: 'expired grant reissue', initialGrants: [EXPIRED_MATCHING_GRANT] },
  ])(
    'selects the returned grant from the denies tab when the $name grants list refetch is stale',
    async ({ initialGrants }) => {
      const api = installApi({ initialGrants, deferGrantRefetch: true });
      const { router, queryClient } = renderScreen(
        `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`,
      );
      const dialog = await openDirectGrantDialog();
      await selectDirectGrantTargetAndScope();
      fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
        target: { value: 'Payments Finding 운영을 맡깁니다.' },
      });
      fireEvent.change(within(dialog).getByLabelText('만료일 · 선택'), {
        target: { value: '2027-01-31' },
      });
      fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ selected: CREATED_GRANT_ID }),
      );
      await waitFor(() =>
        expect(
          api.requests.filter(
            (request) => request.method === 'GET' && request.path === '/permissions/grants',
          ),
        ).toHaveLength(2),
      );
      const post = api.requests.find(
        (request) => request.method === 'POST' && request.path === '/permissions/grants',
      );
      expect(directPermissionGrantSchema.parse(post?.body)).toEqual({
        actor_id: RECIPIENT_ID,
        capability: 'finding.manage',
        managed_system_id: MANAGED_SYSTEM_ID,
        expires_at: '2027-01-31T23:59:59.000Z',
        reason: 'Payments Finding 운영을 맡깁니다.',
      });
      const detail = screen.getByTestId('permission-grants-detail-panel');
      expect(detail).toHaveTextContent('Actor One · Finding 관리');
      expect(detail).toHaveTextContent('Payments');
      expect(detail).toHaveTextContent('2027. 1. 31.');

      await act(async () => api.releaseGrantRefetch());
      await waitFor(() =>
        expect(screen.getByTestId('permission-grants-detail-panel')).toHaveTextContent(
          '2027. 1. 31.',
        ),
      );
      expect(
        queryClient
          .getQueryData<typeof GRANTS>(['permission-grants', 'admin'])
          ?.some((grant) => grant.id === CREATED_GRANT_ID),
      ).toBe(true);

      await act(async () => router.history.back());
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ tab: 'denies', selected: DENY_ID }),
      );
      await act(async () => router.history.forward());
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ selected: CREATED_GRANT_ID }),
      );
    },
  );

  test('keeps the returned grant through a stale refetch while another screen reads the same grants list (#3305 Q6)', async () => {
    const api = installApi({ initialGrants: [], deferGrantRefetch: true });
    function SharedGrantsReader() {
      const client = useQueryClient();
      const grants = useQuery(permissionGrantsListQuery(client));
      return <output aria-label="shared grants">{grants.data?.length ?? '-'}</output>;
    }
    const { router, queryClient } = renderScreen(
      `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`,
      undefined,
      <SharedGrantsReader />,
    );
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: 'Payments Finding 운영을 맡깁니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ selected: CREATED_GRANT_ID }),
    );
    await act(async () => api.releaseGrantRefetch());
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'GET' && request.path === '/permissions/grants',
        ).length,
      ).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['permission-grants', 'admin'] })).toBe(0));
    expect(
      queryClient
        .getQueryData<typeof GRANTS>(['permission-grants', 'admin'])
        ?.some((grant) => grant.id === CREATED_GRANT_ID),
    ).toBe(true);
    expect(screen.getByTestId('permission-grants-detail-panel')).toHaveTextContent('Actor One · Finding 관리');
  });

  test('keeps the current selection when a delayed grant completes after changing tabs', async () => {
    const api = installApi({ deferDirectGrant: true });
    const { router } = renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '새 담당자에게 Finding 운영을 맡깁니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );
    await act(async () =>
      router.navigate({ to: '/admin/permissions/grants', search: { selected: GRANT_ID } }),
    );
    await waitFor(() => expect(router.state.location.search).toEqual({ selected: GRANT_ID }));

    await act(async () => api.releaseDirectGrant());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(router.state.location.search).toEqual({ selected: GRANT_ID });
  });

  test('starts a fresh draft when the direct-grant dialog closes and reopens', async () => {
    installApi();
    renderScreen();
    const firstDialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(firstDialog).getByLabelText('사유 · 필수'), {
      target: { value: '첫 번째 초안입니다.' },
    });
    fireEvent.keyDown(firstDialog, { key: 'Escape' });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());

    const secondDialog = await openDirectGrantDialog();
    expect(within(secondDialog).getByRole('combobox', { name: '대상자' })).toHaveTextContent(
      '대상자를 선택하세요.',
    );
    await selectDirectGrantTargetAndScope();
    expect(within(secondDialog).getByLabelText('사유 · 필수')).toHaveValue('');
  });

  test('does not navigate after an in-flight direct grant completes after unmount', async () => {
    const api = installApi({ deferDirectGrant: true });
    const { router, unmount } = renderScreen(`/admin/permissions/grants?selected=${GRANT_ID}`);
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '화면을 떠나도 생성 결과는 캐시에 반영합니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );

    unmount();
    await act(async () => {
      api.releaseDirectGrant();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(router.state.location.search).toEqual({ selected: GRANT_ID });
  });

  test('uses one key for a rapid submit and unchanged retry, then rotates it for a changed body', async () => {
    const api = installApi({
      deferDirectGrant: true,
      directGrantErrors: [
        { status: 500, code: 'internal.unexpected' },
        { status: 500, code: 'internal.unexpected' },
        null,
      ],
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    const reason = within(dialog).getByLabelText('사유 · 필수');
    fireEvent.change(reason, { target: { value: 'Same normalized intent' } });
    const submit = within(dialog).getByTestId('direct-grant-submit');

    await act(async () => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(1),
    );
    const firstKey = api.requests.find((request) => request.method === 'POST')?.idempotencyKey;
    await act(async () => api.releaseDirectGrant());
    await within(dialog).findByRole('alert');

    fireEvent.click(submit);
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(2),
    );
    await within(dialog).findByRole('alert');
    const secondKey = api.requests.filter((request) => request.method === 'POST')[1]
      ?.idempotencyKey;
    expect(secondKey).toBe(firstKey);

    fireEvent.change(reason, { target: { value: 'Changed normalized intent' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(3),
    );
    const thirdKey = api.requests.filter((request) => request.method === 'POST')[2]?.idempotencyKey;
    expect(thirdKey).not.toBe(firstKey);
    expect(
      directPermissionGrantSchema.parse(
        api.requests.filter((request) => request.method === 'POST').at(-1)?.body,
      ).reason,
    ).toBe('Changed normalized intent');

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    const nextDialog = await openDirectGrantDialog();
    // The first body is now a held candidate for this recipient, so the rotation
    // step grants the same capability×scope to a different recipient instead.
    await selectDirectGrantTargetAndScope('Actor Two');
    fireEvent.change(within(nextDialog).getByLabelText('사유 · 필수'), {
      target: { value: 'Changed normalized intent' },
    });
    fireEvent.click(within(nextDialog).getByTestId('direct-grant-submit'));
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toHaveLength(4),
    );
    expect(api.requests.filter((request) => request.method === 'POST')[3]?.idempotencyKey).not.toBe(
      thirdKey,
    );
  });

  test('discards delayed options for a previous recipient after changing recipients', async () => {
    const api = installApi({
      deferGrantOptionsFor: [RECIPIENT_ID],
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
          candidates: [
            {
              capability: 'workspace.admin',
              managed_system_id: null,
              governance_required: true,
              preflight: { state: 'available' },
            },
          ],
        }),
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [DEFAULT_GRANT_CANDIDATE],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) =>
            request.method === 'GET' &&
            request.path === `/permissions/grant-options?actor_id=${RECIPIENT_ID}`,
        ),
      ).toBe(true),
    );
    expect(within(dialog).queryByTestId('direct-grant-submit')).not.toBeInTheDocument();

    await chooseSelectOption('대상자', /^Admin One/);
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) =>
            request.method === 'GET' &&
            request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Admin One'),
    );
    await act(async () => api.releaseGrantOptions());

    expect(
      await screen.findByRole('checkbox', { name: /관리자 권한.*전체/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: /Finding 관리.*Payments/ }),
    ).not.toBeInTheDocument();
  });

  test('disables an already-held candidate and links to the existing grant', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            {
              capability: 'voc.triage',
              managed_system_id: MANAGED_SYSTEM_ID,
              governance_required: false,
              preflight: { state: 'available' },
            },
            DEFAULT_GRANT_CANDIDATE,
          ],
        }),
      },
    });
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Actor One'),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: /이 대상에 부여할 수 없는 권한/ }));
    const heldOption = await screen.findByRole('checkbox', {
      name: /VOC 분류.*Payments/,
    });
    expect(heldOption).toBeDisabled();
    fireEvent.click(heldOption);
    expect(heldOption).not.toBeChecked();
    expect(within(dialog).getByText('선택 0개')).toBeInTheDocument();
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '이미 보유한 권한을 다시 부여합니다.' },
    });
    expect(within(dialog).getByTestId('direct-grant-submit')).toBeDisabled();
    expect(
      api.requests.some(
        (request) => request.method === 'POST' && request.path === '/permissions/grants',
      ),
    ).toBe(false);

    const link = within(dialog).getByRole('link', { name: /VOC 분류.*기존 권한 보기/ });
    expect(link).toHaveAttribute('href', `/admin/permissions/grants?selected=${GRANT_ID}`);
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // #2409: a department-rule grant the rule policy now excludes (`authorizes: false`) authorizes nothing, so
  // the same tuple stays grantable; the notice still names the row.
  async function openHeldPayments(initialGrants: typeof GRANTS) {
    installApi({
      initialGrants,
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            { capability: 'voc.triage', managed_system_id: MANAGED_SYSTEM_ID, governance_required: false, preflight: { state: 'available' } },
            DEFAULT_GRANT_CANDIDATE,
          ],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await chooseSelectOption('대상자', /^Actor One/);
    await waitFor(() => expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('Actor One'));
    return dialog;
  }

  test('keeps a candidate grantable when its only matching grant is an excluded department-rule grant', async () => {
    const dialog = await openHeldPayments([permissionGrantAdminItemSchema.parse({ ...GRANTS[0], authorizes: false }), ...GRANTS.slice(1)]);
    const option = await within(dialog).findByRole('checkbox', { name: /VOC 분류.*Payments/ });
    expect(option).toBeEnabled();
    fireEvent.click(option);
    expect(option).toBeChecked();
    const held = within(dialog).getByTestId('direct-grant-held');
    expect(held).toHaveTextContent('판정에서 빠진 규칙 부여에 해당하는 권한을 선택해 부여 조건을 확인하세요.');
    expect(held).not.toHaveTextContent('이미 부여된 권한은 다시 선택할 수 없습니다.');
    expect(within(held).getByRole('link', { name: /VOC 분류.*판정에서 빠진 규칙 부여/ }))
      .toHaveAttribute('href', `/admin/permissions/grants?selected=${GRANT_ID}`);
  });

  test('still treats the tuple as held when a valid grant sits beside an excluded rule grant', async () => {
    const valid = permissionGrantAdminItemSchema.parse({ ...GRANTS[0], id: '12121212-1212-4121-8121-121212121212' });
    const dialog = await openHeldPayments([permissionGrantAdminItemSchema.parse({ ...GRANTS[0], authorizes: false }), valid, ...GRANTS.slice(1)]);
    fireEvent.click(within(dialog).getByRole('button', { name: /이 대상에 부여할 수 없는 권한/ }));
    expect(await screen.findByRole('checkbox', { name: /VOC 분류.*Payments/ })).toBeDisabled();
    expect(within(dialog).getByRole('link', { name: /VOC 분류.*기존 권한 보기/ }))
      .toHaveAttribute('href', `/admin/permissions/grants?selected=${valid.id}`);
    expect(within(dialog).queryByRole('link', { name: /판정에서 빠진 규칙 부여/ })).not.toBeInTheDocument();
  });

  test('filters the system actor from recipients and shows login IDs for same names', async () => {
    workspaceActorsMock.actors = [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        display_name: 'Actor One',
        email: 'actor-one@example.com',
        actor_type: 'internal_member',
      },
      {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        display_name: 'System',
        email: 'system@example.com',
        actor_type: 'system',
      },
      {
        id: 'abababab-abab-4bab-8bab-abababababab',
        display_name: 'Actor One',
        email: 'actor-two@example.com',
        actor_type: 'internal_member',
      },
    ];
    installApi();
    renderScreen();

    const dialog = await openDirectGrantDialog();
    fireEvent.click(within(dialog).getByRole('combobox', { name: '대상자' }));
    const options = await screen.findAllByRole('option');

    expect(screen.queryByRole('option', { name: /^System/ })).not.toBeInTheDocument();
    expect(options).toHaveLength(2);
    expect(options.map((option) => option.textContent)).toEqual([
      'Actor One · actor-one',
      'Actor One · actor-two',
    ]);
  });

  test('returns focus to the newly selected row after a successful grant', async () => {
    installApi();
    renderScreen();

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '새 담당자에게 Finding 운영을 맡깁니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

    const list = screen.getByTestId('permission-grants-list');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    const createdRow = await within(list).findByRole('button', {
      name: /Actor One · Finding 관리/,
    });
    await waitFor(() => expect(document.activeElement).toBe(createdRow));
  });

  test('returns focus to the trigger when the granted row is not mounted', async () => {
    const api = installApi({ deferLists: true, deferDirectGrant: true, initialGrants: [] });
    const { router } = renderScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '목록이 아직 비어 있는 상태에서 부여합니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );

    // Changing the selection while the grant is in flight invalidates the submit
    // context: the dialog does not navigate to the created grant, and the pending
    // denies list keeps every row unmounted.
    await act(async () =>
      router.navigate({
        to: '/admin/permissions/grants',
        search: { tab: 'denies', selected: GRANT_ID },
      }),
    );
    await act(async () => api.releaseDirectGrant());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '권한 부여' }));
  });

  test('warns that triage without read cannot see VOC and follows up with one separate read grant', async () => {
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            triagePrerequisiteCandidate('missing'),
            readGrantCandidate({ state: 'available' }),
          ],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    expect(
      within(dialog).getByText('이 권한만으로는 VOC를 볼 수 없습니다. VOC 조회 권한도 필요합니다.'),
    ).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: 'VOC 분류 운영을 맡깁니다.' },
    });
    fireEvent.change(within(dialog).getByLabelText('만료일 · 선택'), {
      target: { value: '2027-06-15' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));

    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));
    expect(directPermissionGrantSchema.parse(grantPosts(api)[0]?.body)).toEqual({
      actor_id: RECIPIENT_ID,
      capability: 'voc.triage',
      managed_system_id: MANAGED_SYSTEM_ID,
      expires_at: '2027-06-15T23:59:59.000Z',
      reason: 'VOC 분류 운영을 맡깁니다.',
    });
    const firstKey = grantPosts(api)[0]?.idempotencyKey;
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(grantPosts(api)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'VOC 조회 권한도 부여' }));
    const followUp = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(within(followUp).getByRole('combobox', { name: '대상자' })).toHaveTextContent(
      'Actor One',
    );
    expect(within(followUp).getByRole('checkbox', { name: /VOC 조회.*Payments/ })).toBeChecked();
    // #1842 review C1: the chosen permission is also shown outside the scroll area, above the footer.
    expect(within(followUp).getByTestId('direct-grant-selected')).toHaveTextContent(/선택: VOC 조회.*Payments/);
    const reason = within(followUp).getByLabelText('사유 · 필수');
    expect(reason).toHaveValue('VOC 분류 운영을 맡깁니다.');
    expect(reason).toBeEnabled();
    expect(within(followUp).getByLabelText('만료일 · 선택')).toHaveValue('2027-06-15');
    expect(
      within(followUp).queryByText(
        '이 권한만으로는 VOC를 볼 수 없습니다. VOC 조회 권한도 필요합니다.',
      ),
    ).not.toBeInTheDocument();

    await waitFor(() => expect(within(followUp).getByTestId('direct-grant-submit')).toBeEnabled());
    fireEvent.click(within(followUp).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(2));
    const second = grantPosts(api)[1];
    expect(directPermissionGrantSchema.parse(second?.body)).toEqual({
      actor_id: RECIPIENT_ID,
      capability: 'voc.read',
      managed_system_id: MANAGED_SYSTEM_ID,
      expires_at: '2027-06-15T23:59:59.000Z',
      reason: 'VOC 분류 운영을 맡깁니다.',
    });
    expect(second?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second?.idempotencyKey).not.toBe(firstKey);
  });

  test('shows no prerequisite notice when voc.read is already held', async () => {
    installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            triagePrerequisiteCandidate('held'),
            readGrantCandidate({ state: 'available' }),
          ],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    expect(
      within(dialog).queryByText(
        '이 권한만으로는 VOC를 볼 수 없습니다. VOC 조회 권한도 필요합니다.',
      ),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('link', { name: '차단 해제 화면 보기' }),
    ).not.toBeInTheDocument();
  });

  test('shows the deny-lift link for a denied voc.read prerequisite and offers no follow-up', async () => {
    const liftRoute = `/admin/permissions/grants?tab=denies&selected=${DENY_ID}`;
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            triagePrerequisiteCandidate('denied'),
            readGrantCandidate({
              state: 'deny_lift',
              deny_ids: [DENY_ID],
              lift_route: liftRoute,
            }),
          ],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    expect(within(dialog).getByRole('link', { name: '차단 해제 화면 보기' })).toHaveAttribute(
      'href',
      liftRoute,
    );
    expect(
      within(dialog).queryByText(
        '이 권한만으로는 VOC를 볼 수 없습니다. VOC 조회 권한도 필요합니다.',
      ),
    ).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: 'VOC 분류 운영을 맡깁니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'VOC 조회 권한도 부여' })).not.toBeInTheDocument();
    expect(directPermissionGrantSchema.parse(grantPosts(api)[0]?.body).capability).toBe(
      'voc.triage',
    );
  });

  test('links the deny list for a denied voc.read prerequisite whose read request is open', async () => {
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            triagePrerequisiteCandidate('denied'),
            readGrantCandidate({
              state: 'request_review',
              request_id: REVIEW_REQUEST_ID,
              review_route: `/admin/permissions/requests?selected=${REVIEW_REQUEST_ID}`,
            }),
          ],
        }),
      },
    });
    renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    expect(
      within(dialog).getByText('VOC 조회 권한은 차단되어 있어 이어서 부여할 수 없습니다.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '차단 해제 화면 보기' })).toHaveAttribute(
      'href',
      '/admin/permissions/grants?tab=denies',
    );

    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: 'VOC 분류 운영을 맡깁니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(grantPosts(api)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'VOC 조회 권한도 부여' })).not.toBeInTheDocument();
    expect(directPermissionGrantSchema.parse(grantPosts(api)[0]?.body).capability).toBe(
      'voc.triage',
    );
  });

  // #1806: the direct-grant recipient picker must offer system Actors as a
  // separate recipient kind, without making them look like people.
  test('defaults to 사람 recipients with email and hides system Actors from the list', async () => {
    workspaceActorsMock.actors = [...DEFAULT_WORKSPACE_ACTORS, SYSTEM_ACTOR];
    installApi();
    renderScreen();
    await openDirectGrantDialog();

    fireEvent.click(screen.getByRole('combobox', { name: '대상자' }));
    expect(
      await screen.findByRole('option', { name: 'Actor One · actor-one' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /검증 리포터/ })).toBeNull();
  });

  test('grants to a system Actor through the existing grant path and shows the token-only hint', async () => {
    workspaceActorsMock.actors = [...DEFAULT_WORKSPACE_ACTORS, SYSTEM_ACTOR];
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [SYSTEM_ACTOR_ID]: grantOptionsFor(SYSTEM_ACTOR_ID, {
          candidates: [
            {
              capability: 'validation.catalog.report',
              managed_system_id: null,
              governance_required: false,
              preflight: { state: 'available' },
            },
          ],
        }),
      },
    });
    renderScreen();
    await openDirectGrantDialog();

    await chooseSelectOption('대상자 유형', '시스템 Actor');
    expect(
      screen.getByText('시스템 Actor는 사람 계정이 아니며 로그인 세션이 없습니다. 서비스 토큰 호출에만 쓰입니다.'),
    ).toBeInTheDocument();
    await chooseSelectOption('대상자', '검증 리포터 · 시스템 Actor');
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent(
        '검증 리포터 · 시스템 Actor',
      ),
    );
    expect(screen.getByTestId('direct-grant-recipient')).not.toHaveTextContent(
      'system-report@example.com',
    );
    expect(
      api.requests.some(
        (request) =>
          request.method === 'GET' &&
          request.path === `/permissions/grant-options?actor_id=${SYSTEM_ACTOR_ID}`,
      ),
    ).toBe(true);

    await chooseSelectOption('부여 권한 및 범위', /규칙 카탈로그 보고/);
    expect(screen.getByTestId('direct-grant-token-only-hint')).toHaveTextContent(
      '토큰 호출 전용 · 사람 로그인 세션 불가 · 토큰 scope도 필요',
    );

    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '리포트 연동을 위해 부여합니다.' },
    });
    fireEvent.click(screen.getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));
    expect(directPermissionGrantSchema.parse(grantPosts(api)[0]?.body)).toMatchObject({
      actor_id: SYSTEM_ACTOR_ID,
      capability: 'validation.catalog.report',
    });
  });

  // #1806 C2: reopening the follow-up dialog from a system Actor draft must
  // restore the recipient kind and recipient from the workspace actor list,
  // so the kind, the picker list, the recipient description and the final
  // POST all name the same system Actor.
  test('restores the system Actor kind and recipient when the follow-up dialog reopens', async () => {
    workspaceActorsMock.actors = [...DEFAULT_WORKSPACE_ACTORS, SYSTEM_ACTOR];
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [SYSTEM_ACTOR_ID]: grantOptionsFor(SYSTEM_ACTOR_ID, {
          candidates: [
            triagePrerequisiteCandidate('missing'),
            readGrantCandidate({ state: 'available' }),
          ],
        }),
      },
    });
    renderScreen();
    await openDirectGrantDialog();

    await chooseSelectOption('대상자 유형', '시스템 Actor');
    await chooseSelectOption('대상자', '검증 리포터 · 시스템 Actor');
    await waitFor(() =>
      expect(screen.getByTestId('direct-grant-recipient')).toHaveTextContent('검증 리포터'),
    );
    await chooseSelectOption('부여 권한 및 범위', /VOC 분류.*Payments/);
    fireEvent.change(screen.getByLabelText('사유 · 필수'), {
      target: { value: '리포트 분류 운영을 맡깁니다.' },
    });
    fireEvent.click(screen.getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(1));
    expect(directPermissionGrantSchema.parse(grantPosts(api)[0]?.body)).toMatchObject({
      actor_id: SYSTEM_ACTOR_ID,
      capability: 'voc.triage',
      managed_system_id: MANAGED_SYSTEM_ID,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'VOC 조회 권한도 부여' }));
    const followUp = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(within(followUp).getByRole('combobox', { name: '대상자 유형' })).toHaveTextContent(
      '시스템 Actor',
    );
    expect(within(followUp).getByRole('combobox', { name: '대상자' })).toHaveTextContent(
      '검증 리포터 · 시스템 Actor',
    );
    expect(within(followUp).getByTestId('direct-grant-recipient')).toHaveTextContent(
      '검증 리포터 · 시스템 Actor',
    );
    // A restored system Actor draft must not fall back to a Role Level.
    expect(within(followUp).getByTestId('direct-grant-recipient')).not.toHaveTextContent('User');
    expect(within(followUp).getByTestId('direct-grant-system-actor-note')).toBeInTheDocument();
    expect(within(followUp).getByRole('checkbox', { name: /VOC 조회.*Payments/ })).toBeChecked();
    // #1842 review C1: the chosen permission is also shown outside the scroll area, above the footer.
    expect(within(followUp).getByTestId('direct-grant-selected')).toHaveTextContent(/선택: VOC 조회.*Payments/);
    expect(within(followUp).getByLabelText('사유 · 필수')).toHaveValue(
      '리포트 분류 운영을 맡깁니다.',
    );

    await waitFor(() => expect(within(followUp).getByTestId('direct-grant-submit')).toBeEnabled());
    fireEvent.click(within(followUp).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(grantPosts(api)).toHaveLength(2));
    expect(directPermissionGrantSchema.parse(grantPosts(api)[1]?.body)).toMatchObject({
      actor_id: SYSTEM_ACTOR_ID,
      capability: 'voc.read',
    });
  });
});

// #1291 B2 — under a host that offers a head target, the direct-grant trigger is drawn there; the form and the focus recovery keep their place in the screen.
function renderHostedScreen(initialPath = '/admin/permissions/grants') {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/permissions/grants',
    validateSearch: (raw) => permissionGrantsSearchSchema.parse(raw),
    component: () => (
      <HeadTargetHost>
        <PermissionGrantsScreen />
      </HeadTargetHost>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

describe('/admin/permissions/grants screen — host head action (#1291 B2)', () => {
  beforeEach(() => {
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    useMeMock.mockReset();
    useWorkspaceSettingsMock.mockReset();
    workspaceActorsMock.actors = null;
  });

  test('draws 권한 부여 once, in the host head and not in the toolbar', async () => {
    installApi();
    renderHostedScreen();

    const trigger = await screen.findByRole('button', { name: '권한 부여' });
    expect(within(screen.getByTestId('host-head')).getByRole('button', { name: '권한 부여' })).toBe(
      trigger,
    );
    expect(screen.getAllByRole('button', { name: '권한 부여' })).toHaveLength(1);
  });

  test('opens one form from the head trigger and returns focus to it when no row is mounted', async () => {
    const api = installApi({ deferLists: true, deferDirectGrant: true, initialGrants: [] });
    const { router } = renderHostedScreen(`/admin/permissions/grants?tab=denies&selected=${DENY_ID}`);

    const dialog = await openDirectGrantDialog();
    expect(screen.getAllByRole('dialog', { name: '권한 부여' })).toHaveLength(1);
    await selectDirectGrantTargetAndScope();
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '머리 버튼으로 연 폼의 초안입니다.' },
    });
    expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue('머리 버튼으로 연 폼의 초안입니다.');
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() =>
      expect(
        api.requests.some(
          (request) => request.method === 'POST' && request.path === '/permissions/grants',
        ),
      ).toBe(true),
    );
    await act(async () =>
      router.navigate({
        to: '/admin/permissions/grants',
        search: { tab: 'denies', selected: GRANT_ID },
      }),
    );
    await act(async () => api.releaseDirectGrant());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(document.activeElement).toBe(
      within(screen.getByTestId('host-head')).getByRole('button', { name: '권한 부여' }),
    );
  });
});

// A blocked place's «운영 콘솔에서 직접 부여» link (#3764 owner decision): the page keys name the target, the reader is the recipient.
describe('/admin/permissions/grants prefilled direct grant from a blocked place', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: PINNED_NOW });
  });
  afterEach(() => {
    onlineManager.setOnline(true);
    focusManager.setFocused(true);
    vi.useRealTimers();
  });

  const grantKeys = (router: ReturnType<typeof renderScreen>['router']) => Object.keys(router.state.location.search).filter((key) => key.startsWith('grant'));
  const posted = (api: ReturnType<typeof installApi>) =>
    api.requests.some((request) => request.method === 'POST' && request.path.startsWith('/permissions/grants'));

  test('opens the form for the reader with the target selected, submits nothing, and drops the keys from the address', async () => {
    const api = installApi({ grantOptionsByActor: { [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { candidates: [DEFAULT_GRANT_CANDIDATE] }) } });
    const { router } = renderScreen(`/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`);

    const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
    await waitFor(() => expect(within(dialog).getByTestId('direct-grant-recipient')).toHaveTextContent('Admin One'));
    expect(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(posted(api)).toBe(false);
  });

  test.each(['offered', 'removed'] as const)('opens a declared Site·process link once and waits for its first catalog (%s)', async (outcome) => {
    const capability = 'ext.sample.edit';
    const api = installApi({ grantOptionsByActor: { [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
      candidates: [{ ...DEFAULT_GRANT_CANDIDATE, capability, managed_system_id: null, scope_kinds: ['site', 'site_room'] }],
    }) } });
    let release!: () => void;
    const catalogWait = new Promise<void>(resolve => { release = resolve; });
    const respond = apiRequestMock.getMockImplementation();
    if (!respond) throw new Error('API response fixture was not installed');
    const path = `/permission-requests/scope-candidates?capability=${capability}`;
    const catalog = vi.fn(async () => {
      await catalogWait;
      return { sites: [{
        site: outcome === 'offered' ? 'S1' : 'S2', label: '', siteGranted: false, rooms: [{ room: 'R1', granted: false }],
      }] };
    });
    apiRequestMock.mockImplementation(async (method, url, parser, options) => {
      if (url === path) return { data: await parseWith(parser, await catalog()) };
      if (url === '/me/permissions/declared-capabilities') {
        return { data: await parseWith(parser, { items: [{ id: capability, display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: 'site_room' }] }) };
      }
      return respond(method, url, parser, options);
    });
    const { router } = renderScreen(`/admin/permissions/grants?grantCapability=${capability}&grantSite=S1&grantRoom=R1`);
    const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
    const form = within(dialog);
    expect(await form.findByRole('radio', { name: /샘플 편집/ })).toBeChecked();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(catalog).toHaveBeenCalledTimes(1);
    const submit = form.getByTestId('direct-grant-submit');
    const footer = form.getByTestId('direct-grant-selected');
    const reason = form.getByLabelText('사유 · 필수');
    if (outcome === 'removed') {
      for (const field of [reason, form.getByLabelText('정책 근거 · 필수'), form.getByLabelText('동료 검토자 부재 사유 · 필수')]) {
        fireEvent.change(field, { target: { value: '검토를 마쳤습니다.' } });
      }
    }
    const loading = 'Site·공정 후보를 불러오는 중입니다.';
    expect(form.getByText(loading, { exact: true })).toBeVisible();
    expect(footer).toHaveTextContent(`샘플 편집 (ext.sample.edit) · ${loading}`);
    expect(submit).toHaveAccessibleDescription(footer.textContent ?? '');
    expect(submit).toBeDisabled();
    await act(async () => { fireEvent.click(submit); });
    expect(posted(api)).toBe(false);
    await act(async () => { release(); });
    const site = await form.findByRole('combobox', { name: 'Site' });
    if (outcome === 'offered') {
      expect(site).toHaveTextContent('S1');
      expect(form.getByRole('combobox', { name: '공정' })).toHaveTextContent('R1');
      await userEvent.setup().keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
      expect(grantKeys(router)).toEqual([]);
      expect(catalog).toHaveBeenCalledTimes(1);
    } else {
      expect(site).toHaveTextContent('Site 선택');
      expect(footer).toHaveTextContent('샘플 편집 (ext.sample.edit) · Site와 공정을 선택하세요.');
      expect(submit).toHaveAccessibleDescription(footer.textContent ?? '');
      expect(submit).toBeDisabled();
      expect(reason).toHaveValue('검토를 마쳤습니다.');
      await act(async () => { fireEvent.click(submit); });
    }
    expect(posted(api)).toBe(false);
  });

  test('explains a Site link for a declared workspace-wide right using the grant options', async () => {
    const capability = 'ext.sample.note';
    const api = installApi({ grantOptionsByActor: { [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
      candidates: [{ ...DEFAULT_GRANT_CANDIDATE, capability, managed_system_id: null }],
    }) } });
    const { router } = renderScreen(`/admin/permissions/grants?grantCapability=${capability}&grantSite=S1`);
    expect(await screen.findByText(/본인에게 직접 부여할 수 없어 부여 창을 열지 않았습니다/)).toBeVisible();
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(posted(api)).toBe(false);
  });

  test.each([
    ['a target the reader cannot be granted', `grantCapability=voc.triage&grantSystem=${MANAGED_SYSTEM_ID}`, 'allowed', /본인에게 직접 부여할 수 없어 부여 창을 열지 않았습니다/],
    ['a workspace that forbids self approval', `grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`, 'forbidden', /자기 승인을 허용하지 않아/],
    ['a room without its site', 'grantCapability=scope.read&grantRoom=RB4', 'allowed', /링크의 부여 대상을 읽을 수 없어/],
  ] as const)('says why and opens no form for %s', async (_name, query, selfPolicy, notice) => {
    const api = installApi({ grantOptionsByActor: { [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy, candidates: [DEFAULT_GRANT_CANDIDATE] }) } });
    const { router } = renderScreen(`/admin/permissions/grants?${query}`);

    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(posted(api)).toBe(false);
  });

  test.each([
    {
      name: 'cached allowed, then fresh forbidden',
      cached: 'allowed' as const,
      invalidated: false,
      fresh: 'forbidden' as const,
      outcome: 'notice' as const,
    },
    {
      name: 'cached allowed and invalidated, then fresh allowed',
      cached: 'allowed' as const,
      invalidated: true,
      fresh: 'allowed' as const,
      outcome: 'open' as const,
    },
    {
      name: 'cached forbidden, then fresh allowed',
      cached: 'forbidden' as const,
      invalidated: false,
      fresh: 'allowed' as const,
      outcome: 'open' as const,
    },
  ])('waits for the options read to finish with a warm cache ($name)', async ({ cached, invalidated, fresh, outcome }) => {
    const api = installApi({
      deferGrantOptionsFor: [SELF_ACTOR_ID],
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: fresh, candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const optionsKey = permissionGrantOptionsKey(SELF_ACTOR_ID);
    queryClient.setQueryData(
      optionsKey,
      grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: cached, candidates: [DEFAULT_GRANT_CANDIDATE] }),
    );
    if (invalidated) {
      await queryClient.invalidateQueries({ queryKey: optionsKey, refetchType: 'none' });
    }

    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
      queryClient,
    );

    await waitFor(() =>
      expect(api.requests.some((request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`)).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    expect(screen.queryByText(/자기 승인을 허용하지 않아/)).toBeNull();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));

    api.releaseGrantOptions();

    if (outcome === 'open') {
      const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
      expect(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
    } else {
      expect(await screen.findByText(/자기 승인을 허용하지 않아/)).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    }
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(posted(api)).toBe(false);
  });

  test.each([
    ['cached forbidden', 'forbidden' as const],
    ['cached allowed', 'allowed' as const],
  ])('keeps the target while offline with %s and opens once the resumed read ends', async (_label, cached) => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey,
      { state: 'approved', decision: { allow: true } },
    );
    queryClient.setQueryData(
      permissionGrantOptionsKey(SELF_ACTOR_ID),
      grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: cached, candidates: [DEFAULT_GRANT_CANDIDATE] }),
    );

    onlineManager.setOnline(false);
    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
      queryClient,
    );

    await waitFor(() =>
      expect(queryClient.getQueryState(permissionGrantOptionsKey(SELF_ACTOR_ID))?.fetchStatus).toBe('paused'),
    );
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    expect(screen.queryByText(/자기 승인을 허용하지 않아/)).toBeNull();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));

    act(() => {
      onlineManager.setOnline(true);
    });

    const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(posted(api)).toBe(false);
  });

  test.each([
    ['cold cache', false],
    ['warm cache', true],
  ] as const)('keeps the target and offers retry when the options read fails (%s)', async (_label, warm) => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    api.failGrantOptions(new Error('grant options failed'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (warm) {
      queryClient.setQueryData(
        permissionGrantOptionsKey(SELF_ACTOR_ID),
        grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      );
    }

    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
      queryClient,
    );

    const notice = await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
    const statusRegion = notice.closest('[role="status"]');
    expect(statusRegion).not.toBeNull();
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));

    api.failGrantOptions(undefined);
    fireEvent.click(within(statusRegion as HTMLElement).getByRole('button', { name: '다시 확인' }));

    const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(screen.queryByText(/부여할 수 있는 권한을 확인하지 못해/)).toBeNull();
    expect(posted(api)).toBe(false);
  });

  test('keeps a manual draft untouched and clears grant keys when a failed prefill read later recovers', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, { candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    api.failGrantOptions(new Error('grant options failed'), SELF_ACTOR_ID);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.mount();
    try {
      const { router } = renderScreen(
        `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
        queryClient,
      );

      await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
      const dialog = await openDirectGrantDialog();
      await selectDirectGrantTargetAndScope('Actor One', /Finding 관리.*Payments/);
      fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
        target: { value: '수동으로 입력한 부여 사유' },
      });

      await waitFor(() => expect(grantKeys(router)).toEqual([]));

      api.failGrantOptions(undefined);
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await act(() => queryClient.refetchQueries({ queryKey: permissionGrantOptionsKey(SELF_ACTOR_ID) }));

      expect(within(dialog).getByRole('combobox', { name: '대상자' })).toHaveTextContent('Actor One');
      expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue('수동으로 입력한 부여 사유');
      expect(grantKeys(router)).toEqual([]);
    } finally {
      queryClient.unmount();
    }
  });

  test('keeps a manual draft untouched and does not reopen a second form when a held first prefill read finishes', async () => {
    const api = installApi({
      deferGrantOptionsFor: [SELF_ACTOR_ID],
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, { candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
    );

    await waitFor(() =>
      expect(api.requests.some((request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`)).toBe(true),
    );

    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /Finding 관리.*Payments/);
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: '열어 둔 수동 초안' },
    });

    await act(async () => api.releaseGrantOptions());

    expect(within(dialog).getByRole('combobox', { name: '대상자' })).toHaveTextContent('Actor One');
    expect(within(dialog).getByLabelText('사유 · 필수')).toHaveValue('열어 둔 수동 초안');
    await waitFor(() => expect(grantKeys(router)).toEqual([]));

    const [firstCancelButton] = within(dialog).getAllByRole('button', { name: '취소' });
    expect(firstCancelButton).toBeDefined();
    if (firstCancelButton) fireEvent.click(firstCancelButton);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
  });

  test('hides Retry and sends no new grant-options request when admin access is lost after a failed read', async () => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    api.failGrantOptions(new Error('grant options failed'));
    const { queryClient } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
    );

    const notice = await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
    const statusRegion = notice.closest('[role="status"]') as HTMLElement;
    expect(within(statusRegion).getByRole('button', { name: '다시 확인' })).toBeInTheDocument();

    const optionsRequestsBefore = api.requests.filter(
      (request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
    ).length;

    api.setAdminAllowed(false);
    api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => queryClient.refetchQueries({ queryKey: WORKSPACE_ADMIN_CHECK_KEY }));
    await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    const optionsRequestsAfter = api.requests.filter(
      (request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
    ).length;
    expect(optionsRequestsAfter).toBe(optionsRequestsBefore);
  });

  test.each([
    ['cold cache', false],
    ['warm cache', true],
  ] as const)(
    'deduplicates repeated Retry presses, keeps focus on Retry while busy, and hands off focus to Close then Grant permission (%s)',
    async (_label, warm) => {
      const api = installApi({
        grantOptionsByActor: {
          [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        },
      });
      api.failGrantOptions(new Error('grant options failed'));
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      if (warm) {
        queryClient.setQueryData(
          permissionGrantOptionsKey(SELF_ACTOR_ID),
          grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        );
      }

      renderScreen(
        `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
        queryClient,
      );

      const notice = await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
      expect(notice.textContent).toContain('다시 확인');
      const statusRegion = notice.closest('[role="status"]') as HTMLElement;
      const retryButton = within(statusRegion).getByRole('button', { name: '다시 확인' });

      const optionsRequestsBefore = api.requests.filter(
        (request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
      ).length;

      api.failGrantOptions(undefined);
      api.setGrantOptions(
        SELF_ACTOR_ID,
        grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'forbidden', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      );
      const releaseRetry = api.holdNextGrantOptions();

      retryButton.focus();
      expect(document.activeElement).toBe(retryButton);
      fireEvent.click(retryButton);
      fireEvent.click(retryButton);

      await waitFor(() => expect(retryButton).toHaveAttribute('aria-busy', 'true'));
      expect(retryButton).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(retryButton);

      const optionsRequestsDuring = api.requests.filter(
        (request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
      ).length;
      expect(optionsRequestsDuring).toBe(optionsRequestsBefore + 1);
      expect(document.activeElement).toBe(retryButton);

      act(() => releaseRetry());

      await screen.findByText(/자기 승인을 허용하지 않아/);
      expect(within(statusRegion).queryByRole('button', { name: '다시 확인' })).toBeNull();
      const closeButton = within(statusRegion).getByRole('button', { name: '닫기' });
      expect(document.activeElement).toBe(closeButton);

      fireEvent.click(closeButton);
      await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '권한 부여' }));
    },
  );

  test('opens the read follow-up form and clears a pending prefill target', async () => {
    const api = installApi({
      initialGrants: [],
      grantOptionsByActor: {
        [RECIPIENT_ID]: grantOptionsFor(RECIPIENT_ID, {
          candidates: [
            triagePrerequisiteCandidate('missing'),
            readGrantCandidate({ state: 'available' }),
          ],
        }),
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, {
          selfPolicy: 'allowed',
          candidates: [DEFAULT_GRANT_CANDIDATE],
        }),
      },
    });
    const { router } = renderScreen();
    const dialog = await openDirectGrantDialog();
    await selectDirectGrantTargetAndScope('Actor One', /VOC 분류.*Payments/);
    fireEvent.change(within(dialog).getByLabelText('사유 · 필수'), {
      target: { value: 'VOC 분류 권한을 부여합니다.' },
    });
    fireEvent.click(within(dialog).getByTestId('direct-grant-submit'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());

    api.failGrantOptions(new Error('grant options failed'));
    await act(() =>
      router.navigate({
        to: '/admin/permissions/grants',
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          grantCapability: 'finding.manage',
          grantSystem: MANAGED_SYSTEM_ID,
        }),
      }),
    );

    await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
    await waitFor(() => expect(grantKeys(router)).toEqual([]));

    fireEvent.click(screen.getByRole('button', { name: 'VOC 조회 권한도 부여' }));
    const followUp = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(within(followUp).getByRole('combobox', { name: '대상자' })).toHaveTextContent('Actor One');
    expect(within(followUp).getByRole('checkbox', { name: /VOC 조회.*Payments/ })).toBeChecked();
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(screen.queryByText(/부여할 수 있는 권한을 확인하지 못해/)).toBeNull();
  });

  test.each([
    { push: 'tab' as const, ending: 'retry' as const },
    { push: 'tab' as const, ending: 'close' as const },
    { push: 'row' as const, ending: 'retry' as const },
    { push: 'row' as const, ending: 'close' as const },
  ])('does not replay a consumed prefill on Back after a failed read, $push push, and $ending', async ({ push, ending }) => {
    const api = installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    api.failGrantOptions(new Error('grant options failed'));
    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
    );

    const notice = await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
    const statusRegion = notice.closest('[role="status"]') as HTMLElement;

    if (push === 'tab') {
      fireEvent.mouseDown(screen.getByRole('tab', { name: /^차단/ }));
      await waitFor(() => expect(router.state.location.search.tab).toBe('denies'));
    } else {
      fireEvent.click(await screen.findByRole('button', { name: /Actor Two · 관리자 권한/ }));
      await waitFor(() => expect(router.state.location.search.selected).toBe(SECOND_GRANT_ID));
    }

    api.failGrantOptions(undefined);
    if (ending === 'retry') {
      fireEvent.click(within(statusRegion).getByRole('button', { name: '다시 확인' }));
      const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
      const [cancelButton] = within(dialog).getAllByRole('button', { name: '취소' });
      expect(cancelButton).toBeDefined();
      if (cancelButton) fireEvent.click(cancelButton);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());
    } else {
      fireEvent.click(within(statusRegion).getByRole('button', { name: '닫기' }));
      await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    }

    const optionsBeforeBack = api.requests.filter(
      (request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`,
    ).length;

    await act(async () => router.history.back());
    if (push === 'tab') {
      await waitFor(() => expect(router.state.location.search.tab).toBeUndefined());
    } else {
      await waitFor(() => expect(router.state.location.search.selected).not.toBe(SECOND_GRANT_ID));
    }

    expect(grantKeys(router)).toEqual([]);
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      api.requests.filter((request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`).length,
    ).toBe(optionsBeforeBack);
  });

  test.each(['tab', 'row'] as const)(
    'does not replay a prefill on Back after a held first read and a %s push',
    async (push) => {
      const api = installApi({
        deferGrantOptionsFor: [SELF_ACTOR_ID],
        grantOptionsByActor: {
          [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        },
      });
      const { router } = renderScreen(
        `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
      );

      await waitFor(() =>
        expect(api.requests.some((request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`)).toBe(true),
      );

      if (push === 'tab') {
        fireEvent.mouseDown(screen.getByRole('tab', { name: /^차단/ }));
        await waitFor(() => expect(router.state.location.search.tab).toBe('denies'));
      } else {
        fireEvent.click(await screen.findByRole('button', { name: /Actor Two · 관리자 권한/ }));
        await waitFor(() => expect(router.state.location.search.selected).toBe(SECOND_GRANT_ID));
      }

      await act(async () => api.releaseGrantOptions());
      const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
      const [cancelButton] = within(dialog).getAllByRole('button', { name: '취소' });
      expect(cancelButton).toBeDefined();
      if (cancelButton) fireEvent.click(cancelButton);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());

      await act(async () => router.history.back());
      if (push === 'tab') {
        await waitFor(() => expect(router.state.location.search.tab).toBeUndefined());
      } else {
        await waitFor(() => expect(router.state.location.search.selected).not.toBe(SECOND_GRANT_ID));
      }

      expect(grantKeys(router)).toEqual([]);
      expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  test('removes grant keys from the address on arrival while the options read is still held', async () => {
    const api = installApi({
      deferGrantOptionsFor: [SELF_ACTOR_ID],
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
    );

    await waitFor(() =>
      expect(api.requests.some((request) => request.path === `/permissions/grant-options?actor_id=${SELF_ACTOR_ID}`)).toBe(true),
    );
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
    expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull();

    await act(async () => api.releaseGrantOptions());
    const dialog = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(await within(dialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
  });

  test('opens the form again when the same direct-grant link is followed a second time', async () => {
    installApi({
      grantOptionsByActor: {
        [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
      },
    });
    const { router } = renderScreen(
      `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
    );

    const firstDialog = await screen.findByRole('dialog', { name: '권한 부여' });
    const [cancelButton] = within(firstDialog).getAllByRole('button', { name: '취소' });
    expect(cancelButton).toBeDefined();
    if (cancelButton) fireEvent.click(cancelButton);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '권한 부여' })).toBeNull());

    await act(() =>
      router.navigate({
        to: '/admin/permissions/grants',
        search: { grantCapability: 'finding.manage', grantSystem: MANAGED_SYSTEM_ID },
      }),
    );

    const secondDialog = await screen.findByRole('dialog', { name: '권한 부여' });
    expect(await within(secondDialog).findByRole('checkbox', { name: /Finding 관리.*Payments/ })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(grantKeys(router)).toEqual([]));
  });

  test.each(['retry', 'close'] as const)(
    'removes the notice and moves focus to the active tab when admin access is lost with focus on %s',
    async (focused) => {
      const api = installApi({
        grantOptionsByActor: {
          [SELF_ACTOR_ID]: grantOptionsFor(SELF_ACTOR_ID, { selfPolicy: 'allowed', candidates: [DEFAULT_GRANT_CANDIDATE] }),
        },
      });
      api.failGrantOptions(new Error('grant options failed'));
      const { queryClient } = renderScreen(
        `/admin/permissions/grants?grantCapability=finding.manage&grantSystem=${MANAGED_SYSTEM_ID}`,
      );

      const notice = await screen.findByText(/부여할 수 있는 권한을 확인하지 못해/);
      const statusRegion = notice.closest('[role="status"]') as HTMLElement;
      const control = within(statusRegion).getByRole('button', {
        name: focused === 'retry' ? '다시 확인' : '닫기',
      });
      control.focus();
      expect(document.activeElement).toBe(control);

      api.setAdminAllowed(false);
      api.failList('grants', new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      await act(() => queryClient.refetchQueries({ queryKey: WORKSPACE_ADMIN_CHECK_KEY }));
      await act(() => queryClient.refetchQueries({ queryKey: permissionGrantsListKey }));

      await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
      const activeTabButton = screen.getByRole('tab', { name: /권한/ });
      await waitFor(() => expect(document.activeElement).toBe(activeTabButton));
      expect(document.activeElement).not.toBe(document.body);
    },
  );
});

test.each([
  ['grantCapability', 'finding.manage', true],
  ['grantCapability', 'not.a.capability', false],
  ['grantSystem', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true],
  ['grantSystem', 'payments', false],
  ['grantSite', 'SITE-B', true],
  ['grantSite', 'SITE\u0007B', false],
  ['grantRoom', '', false],
] as const)('the grants page accepts %s=%s only when valid (#3764, a refused value is rejected by the platform)', (key, value, valid) => {
  expect(isPermissionGrantsSearchValueValid(key, value)).toBe(valid);
});
