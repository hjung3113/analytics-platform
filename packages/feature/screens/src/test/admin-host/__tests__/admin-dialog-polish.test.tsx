import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AnalyticsAreasAdminPage } from '../screens';
import { ManagedSystemsAdminPage } from '../screens';

function response(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

function renderPage(path: string, component: () => React.ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const route = createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

// One active system with one active area; archiving either removes it from the next list read.
function installFetch(gate?: { list: Promise<void> | null }) {
  const archived = { ms: false, aa: false };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith('/me/permissions/check'))
      return response({ state: 'approved', decision: { allow: true } });
    if (init?.method === 'POST' && url === '/managed-systems/a1111111-1111-4111-8111-111111111111/archive') {
      archived.ms = true;
      return response({});
    }
    if (init?.method === 'POST' && url === '/analytics-areas/b1111111-1111-4111-8111-111111111111/archive') {
      archived.aa = true;
      return response({});
    }
    // Hold the list read that follows an archive until the test releases it.
    if (gate?.list && (archived.ms || archived.aa)) await gate.list;
    if (url.startsWith('/managed-systems'))
      return response({
        items: [
          {
            id: 'a1111111-1111-4111-8111-111111111111',
            slug: 'active',
            name: 'Active',
            external_key: null,
            owner_actor_id: null,
            created_at: '2026-01-01T00:00:00.000Z',
            archived_at: null,
          },
        ].filter(() => !archived.ms),
      });
    return response({
      items: [
        {
          id: 'b1111111-1111-4111-8111-111111111111',
          managed_system_id: 'a1111111-1111-4111-8111-111111111111',
          slug: 'active-area',
          name: 'Active Area',
          owner_team_id: null,
          created_at: '2026-01-01T00:00:00.000Z',
          archived_at: null,
        },
      ].filter(() => !archived.aa),
      total: 1,
    });
  });
}

const msOpen = async () => {
  const trigger = await screen.findByRole('button', { name: 'Active 설정' });
  fireEvent.click(trigger);
  await screen.findByTestId('ms-edit-dialog');
  return trigger;
};

const aaOpen = async () => {
  const trigger = await screen.findByTestId('aa-detail-active-area');
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('button', { name: 'Active Area 편집' }));
  await screen.findByTestId('aa-edit-dialog');
  return trigger;
};

const surfaces = [
  {
    label: 'Managed System',
    path: '/admin/managed-systems',
    page: ManagedSystemsAdminPage,
    open: msOpen,
    dialog: 'ms-edit-dialog',
    archive: 'archive-active',
    heading: '레지스트리',
  },
  {
    label: 'Analytics Area',
    path: '/admin/analytics-areas',
    page: AnalyticsAreasAdminPage,
    open: aaOpen,
    dialog: 'aa-edit-dialog',
    archive: 'aa-archive-active-area',
    heading: '카탈로그',
  },
] as const;

describe('admin settings dialogs', () => {
  afterEach(() => vi.restoreAllMocks());

  test('row buttons carry the record name in their accessible name', async () => {
    installFetch();
    renderPage('/admin/managed-systems', ManagedSystemsAdminPage);
    expect(await screen.findAllByRole('button', { name: 'Active 설정' })).toHaveLength(1);
  });

  test.each(surfaces)('$label dialog returns focus to the row trigger on Escape', async (s) => {
    installFetch();
    renderPage(s.path, s.page);
    const trigger = await s.open();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId(s.dialog)).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  test.each(surfaces)('$label archive moves focus to the list heading', async (s) => {
    installFetch();
    renderPage(s.path, s.page);
    await s.open();
    fireEvent.click(await screen.findByTestId(s.archive));
    const confirm = await screen.findByTestId(`${s.archive}-confirm-dialog`);
    fireEvent.click(within(confirm).getByRole('button', { name: '보관' }));
    await waitFor(() => expect(screen.queryByTestId(s.dialog)).toBeNull());
    await waitFor(() => expect(screen.getByRole('heading', { name: s.heading })).toHaveFocus());
  });

  test.each(surfaces)(
    '$label archive falls back to the heading only after the slow list drops the row',
    async (s) => {
      let release: () => void = () => {};
      installFetch({
        list: new Promise<void>((resolve) => {
          release = resolve;
        }),
      });
      renderPage(s.path, s.page);
      const trigger = await s.open();
      fireEvent.click(await screen.findByTestId(s.archive));
      const confirm = await screen.findByTestId(`${s.archive}-confirm-dialog`);
      fireEvent.click(within(confirm).getByRole('button', { name: '보관' }));
      await waitFor(() => expect(screen.queryByTestId(s.dialog)).toBeNull());
      // The dialog is closed while the old row is still rendered: focus returns to it.
      await waitFor(() => expect(trigger).toHaveFocus());
      release();
      await waitFor(() => expect(trigger).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('heading', { name: s.heading })).toHaveFocus());
    },
  );

  // #2574 variant a+c: a blank name used to reach the server and come back as a dialog-level message.
  test.each([
    { label: 'Managed System', path: '/admin/managed-systems', page: ManagedSystemsAdminPage, open: msOpen, form: 'edit-managed-system-form-active', input: 'name-input-active' },
    { label: 'Analytics Area', path: '/admin/analytics-areas', page: AnalyticsAreasAdminPage, open: aaOpen, form: 'edit-analytics-area-form-active-area', input: 'aa-name-input-active-area' },
  ])('$label edit catches a blank name on the field, focused, without a write', async (s) => {
    installFetch();
    const fetchSpy = vi.mocked(globalThis.fetch);
    renderPage(s.path, s.page);
    await s.open();
    const input = screen.getByTestId(s.input);
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.submit(screen.getByTestId(s.form));

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAccessibleDescription('이름을 입력해 주세요.');
    await waitFor(() => expect(input).toHaveFocus());
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);

    fireEvent.change(input, { target: { value: 'Renamed' } });
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  test('Managed System settings ask before discarding unsaved edits; clean ones close at once', async () => {
    installFetch();
    renderPage('/admin/managed-systems', ManagedSystemsAdminPage);
    await msOpen();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).toBeNull());

    await msOpen();
    fireEvent.change(screen.getByTestId('name-input-active'), { target: { value: 'Renamed' } });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByText('작성 중인 내용을 버릴까요?')).toBeInTheDocument();
    expect(screen.getByTestId('ms-edit-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText('작성 중인 내용을 버릴까요?')).toBeNull());
    expect(screen.getByTestId('name-input-active')).toHaveValue('Renamed');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).toBeNull());
  });
});

test('locks Managed System edits and Archive while a PATCH is in flight', async () => {
  installFetch();
  const read = vi.mocked(globalThis.fetch).getMockImplementation();
  if (!read) throw new Error('Missing fetch fixture');
  let finish!: (result: Response) => void;
  const patch = vi.fn((_body: unknown) => new Promise<Response>(resolve => { finish = resolve; }));
  vi.mocked(globalThis.fetch).mockImplementation((input, init) =>
    init?.method === 'PATCH' ? patch(JSON.parse(String(init.body))) : read(input, init));
  try {
    renderPage('/admin/managed-systems', ManagedSystemsAdminPage);
    await msOpen();
    const user = userEvent.setup();
    const name = screen.getByTestId('name-input-active');
    await user.clear(name);
    await user.type(name, 'Submitted');
    const save = screen.getByTestId('save-active');
    await user.click(save);
    await waitFor(() => expect(patch).toHaveBeenCalledExactlyOnceWith({ name: 'Submitted' }));
    await user.type(name, ' late');
    expect(name).toHaveValue('Submitted');
    expect(screen.getByTestId('external-key-input-active')).toHaveAttribute('readonly');
    expect(screen.getByTestId('edit-default-owner-active')).toBeDisabled();
    expect(screen.getByTestId('edit-default-reviewer-active')).toBeDisabled();
    expect(screen.getByTestId('archive-active')).toBeDisabled();
    expect(save).toBeEnabled();
    expect(save).toHaveAttribute('aria-disabled', 'true');
    finish(response({}));
    await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).toBeNull());
  } finally {
    vi.restoreAllMocks();
  }
});
