import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { permissionCheckQueryOptions } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { findingActors, populatedFinding } from '../../../../../test/fixtures/finding-detail';
import { FullFindingDetail } from '../FullFindingDetail';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="#test">{children}</a>,
  useRouter: () => undefined,
  useNavigate: () => vi.fn(),
}));

vi.mock('../../../hooks/useEvidenceHighlights', () => ({
  useEvidenceHighlights: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { role_level: 'admin' } }, confirmed: { actor: { role_level: 'admin' } } }),
}));

const [eligible] = findingActors.actors;
if (!eligible) throw new Error('Missing eligible actor fixture');
const grantedUser = {
  id: 'd1000000-0000-4000-8000-000000000098',
  display_name: '지정 권한이 있는 사용자',
  email: 'user@example.test',
  role_level: 'user',
  actor_type: 'internal_member',
};
const wrongSystem = {
  id: 'd1000000-0000-4000-8000-000000000099',
  display_name: '다른 시스템 담당자',
  email: 'other@example.test',
  role_level: 'developer',
  actor_type: 'internal_member',
};
const finding = { ...populatedFinding, owner_actor_id: wrongSystem.id };
const endpoint = `/findings/${finding.id}/owner-candidates`;

afterEach(() => vi.unstubAllGlobals());

it('blocks another owner save immediately after a 403 and recovers from a fresh manage hint', async () => {
  const user = userEvent.setup();
  const write = vi.fn(() => Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 }));
  const manageQuery = ['permission-check', 'finding.manage', finding.primary_managed_system_id];
  const expectedScope = new URLSearchParams({
    capability: 'finding.manage', managed_system_id: finding.primary_managed_system_id,
  });
  const approved = { state: 'approved', decision: { allow: true } };
  let finishCheck!: (response: Response) => void;
  const pendingCheck = new Promise<Response>((resolve) => { finishCheck = resolve; });
  const check = vi.fn()
    .mockImplementationOnce(() => Response.json(approved))
    .mockImplementationOnce(() => pendingCheck);
  const client = renderDetail(() => Response.json({
    actors: [{ id: eligible.id, display_name: eligible.display_name }],
  }), (url, init) => {
    if (url.pathname === '/me/permissions/check' && url.searchParams.toString() === expectedScope.toString()) {
      return check();
    }
    if (url.pathname === `/findings/${finding.id}` && init?.method === 'PATCH') return write();
  });
  await waitFor(() => expect(client.getQueryData(manageQuery)).toEqual(approved));
  check.mockClear();

  const field = within(screen.getByTestId('finding-owner-field'));
  await user.click(field.getByRole('button', { name: '담당자 변경' }));
  openOptions();
  await user.click(await screen.findByRole('option', { name: eligible.display_name }));
  const save = field.getByRole('button', { name: '저장' });
  expect(save).toBeEnabled();
  await user.click(save);
  expect(await field.findByRole('alert')).toBeVisible();
  expect(save).toBeDisabled();
  expect(field.getByRole('combobox')).toBeDisabled();
  expect(field.queryByText(eligible.display_name)).not.toBeInTheDocument();
  await user.click(save);
  expect(write).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishCheck(Response.json({ state: 'revoked', decision: { allow: false } }));
  });
  await waitFor(() => expect(client.getQueryData(manageQuery)).toMatchObject({ state: 'revoked' }));
  expect(save).toBeDisabled();
  check.mockImplementationOnce(() => Response.json(approved));
  await act(async () => {
    await client.invalidateQueries({ queryKey: manageQuery, exact: true });
  });
  await waitFor(() => expect(save).toBeEnabled());
  openOptions();
  expect(await screen.findByRole('option', { name: eligible.display_name })).toBeVisible();
});

function renderDetail(
  readCandidates: () => Response | Promise<Response>,
  override?: (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined,
) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const response = override?.(url, init);
    if (response) return response;
    const path = url.pathname;
    if (path === endpoint) return readCandidates();
    if (path === '/actors') return Response.json({ actors: [eligible, wrongSystem, grantedUser] });
    return Response.json({ items: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  retireRefusedAnswers(client);
  render(
    <QueryClientProvider client={client}>
      <FullFindingDetail finding={finding} />
    </QueryClientProvider>,
  );
  return client;
}

function openOptions() {
  const picker = screen.getByRole('combobox', { name: '담당자' });
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const response = new Promise<Response>((finish) => { resolve = finish; });
  return { response, resolve };
}

it('keeps Save disabled when a manage check that started before the 403 returns allow', async () => {
  const user = userEvent.setup();
  const write = deferredResponse();
  const oldCheck = deferredResponse();
  const freshCheck = deferredResponse();
  const denied = () => Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 });
  const approved = () => Response.json({ state: 'approved', decision: { allow: true } });
  const patchOwner = vi.fn(() => write.response);
  const check = vi.fn()
    .mockImplementationOnce(() => oldCheck.response)
    .mockImplementationOnce(() => freshCheck.response);
  const managedSystemId = finding.primary_managed_system_id;
  const manageOptions = permissionCheckQueryOptions({ capability: 'finding.manage', managedSystemId });
  const client = renderDetail(() => Response.json({
    actors: [{ id: eligible.id, display_name: eligible.display_name }],
  }), (url, init) => {
    if (url.pathname === `/findings/${finding.id}` && init?.method === 'PATCH') return patchOwner();
    if (url.pathname === '/me/permissions/check' &&
        url.searchParams.get('capability') === 'finding.manage' &&
        url.searchParams.get('managed_system_id') === managedSystemId) return check();
  });

  try {
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    // Join the pending read so the test can wait for Query to handle its outcome.
    const oldResult = Promise.allSettled([client.fetchQuery(manageOptions)]);
    const field = within(screen.getByTestId('finding-owner-field'));
    await user.click(field.getByRole('button', { name: '담당자 변경' }));
    openOptions();
    await user.click(await screen.findByRole('option', { name: '미배정' }));
    const save = field.getByRole('button', { name: '저장' });
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(patchOwner).toHaveBeenCalledOnce());
    expect(check).toHaveBeenCalledOnce();

    write.resolve(denied());
    expect(await field.findByRole('alert')).toBeVisible();
    expect(save).toBeDisabled();

    await act(async () => {
      oldCheck.resolve(approved());
      await oldResult;
      // Query delivers its batched observer notifications on the next task.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(save).toBeDisabled();
    expect(check).toHaveBeenCalledTimes(2);

    await act(async () => { freshCheck.resolve(approved()); });
    await waitFor(() => expect(save).toBeEnabled());
  } finally {
    cleanup();
    write.resolve(denied());
    oldCheck.resolve(approved());
    freshCheck.resolve(approved());
  }
});

it.each(['same session', 'replacement session'])(
  'leaves the reopened editor’s pending reads alone after a late 403 in the %s',
  async (session) => {
    const user = userEvent.setup();
    const save = deferredResponse();
    const candidates = deferredResponse();
    const permission = deferredResponse();
    const approved = { state: 'approved', decision: { allow: true } };
    const candidateSignals: AbortSignal[] = [];
    const permissionSignals: AbortSignal[] = [];
    const write = vi.fn(() => save.response);
    let reopened = false;
    const client = renderDetail(() => Response.json({
      actors: [{ id: eligible.id, display_name: eligible.display_name }],
    }), (url, init) => {
      if (url.pathname === `/findings/${finding.id}` && init?.method === 'PATCH') return write();
      if (url.pathname === '/me/permissions/check' &&
          url.searchParams.get('capability') === 'finding.manage' &&
          url.searchParams.get('managed_system_id') === finding.primary_managed_system_id) {
        if (!reopened) return Response.json(approved);
        if (!init?.signal) throw new Error('Expected an abortable permission request');
        permissionSignals.push(init.signal);
        return permission.response;
      }
      if (url.pathname === endpoint && reopened) {
        if (!init?.signal) throw new Error('Expected an abortable candidate request');
        candidateSignals.push(init.signal);
        return candidates.response;
      }
    });

    await user.click(screen.getByRole('button', { name: '담당자 변경' }));
    openOptions();
    await user.click(await screen.findByRole('option', { name: eligible.display_name }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());

    cleanup();
    if (session === 'replacement session') {
      // FeatureBridge clears the shared client before mounting the next session.
      client.clear();
    } else {
      await client.invalidateQueries({ queryKey: ['permission-check', 'finding.manage'] });
    }
    reopened = true;
    render(
      <QueryClientProvider client={client}>
        <FullFindingDetail finding={finding} />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: '담당자 변경' }));
    expect(await screen.findByText('담당자 후보를 불러오는 중…')).toBeVisible();
    await waitFor(() => expect(permissionSignals).toHaveLength(1));
    expect(candidateSignals).toHaveLength(1);

    const denialHandled = new Promise<void>((resolve) => {
      const unsubscribe = client.getMutationCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'error') {
          unsubscribe();
          resolve();
        }
      });
    });
    await act(async () => {
      save.resolve(Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 }));
      await denialHandled;
    });
    expect({
      candidatesAborted: candidateSignals.map((signal) => signal.aborted),
      permissionsAborted: permissionSignals.map((signal) => signal.aborted),
    }).toEqual({ candidatesAborted: [false], permissionsAborted: [false] });
    expect(screen.getByText('담당자 후보를 불러오는 중…')).toBeVisible();

    openOptions();
    expect(await screen.findByRole('option', { name: '미배정' })).toBeVisible();
    expect(screen.queryByRole('option', { name: eligible.display_name })).not.toBeInTheDocument();
    await act(async () => {
      permission.resolve(Response.json(approved));
      candidates.resolve(Response.json({
        actors: [{ id: grantedUser.id, display_name: grantedUser.display_name }],
      }));
    });
    expect(await screen.findByRole('option', { name: grantedUser.display_name })).toBeVisible();
  },
);

it('offers the scoped candidates and keeps the ineligible persisted owner visible as a label', async () => {
  renderDetail(() =>
    Response.json({
      actors: [eligible, grantedUser].map(({ id, display_name }) => ({ id, display_name })),
    }),
  );
  expect(await screen.findByText(wrongSystem.display_name)).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: '담당자 변경' }));
  openOptions();
  expect(await screen.findByRole('option', { name: eligible.display_name })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: wrongSystem.display_name })).not.toBeInTheDocument();
  expect(screen.getByRole('option', { name: grantedUser.display_name })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: '미배정' })).toBeInTheDocument();
});


it('withdraws previously loaded people during a refetch and after it fails, then retries', async () => {
  const allowed = () => Response.json({
    actors: [{ id: eligible.id, display_name: eligible.display_name }],
  });
  let resolveRefetch!: (response: Response) => void;
  const failedRefetch = new Promise<Response>((resolve) => { resolveRefetch = resolve; });
  const read = vi.fn<() => Response | Promise<Response>>(allowed)
    .mockImplementationOnce(allowed)
    .mockImplementationOnce(() => failedRefetch)
    .mockImplementationOnce(() => Response.json({ actors: [] }));
  const client = renderDetail(read);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '담당자 변경' }));
  openOptions();
  const candidate = await screen.findByRole('option', { name: eligible.display_name });
  await user.click(candidate);
  const save = screen.getByRole('button', { name: '저장' });
  expect(save).toBeEnabled();

  await act(async () => {
    void client.invalidateQueries({ queryKey: ['finding-owner-candidates', finding.workspace_id, finding.id] });
  });
  expect(await screen.findByText('담당자 후보를 불러오는 중…')).toBeVisible();
  expect(save).toBeDisabled();
  await act(async () => {
    resolveRefetch(Response.json({ code: 'permission.denied', message: 'denied' }, { status: 403 }));
  });
  expect(await screen.findByText('담당자 후보를 불러오지 못했습니다.')).toBeVisible();
  openOptions();
  expect(await screen.findByRole('option', { name: '미배정' })).toBeVisible();
  expect(screen.queryByRole('option', { name: eligible.display_name })).not.toBeInTheDocument();
  await user.click(screen.getByRole('option', { name: '미배정' }));
  expect(save).toBeEnabled();

  await user.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(screen.getByText('지정할 수 있는 담당자가 없습니다.')).toBeVisible());
});
