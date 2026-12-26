// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateClusterModal } from '../components/modals/CreateClusterModal';
import { type HostSeam, HostSeamProvider } from '../../../lib/host/host-seam';

const SYSTEM = '99999999-9999-9999-9999-999999999999';
const ID = '10000000-0000-4000-8000-000000000001';
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  useNavigate: () => () => undefined,
  useHere: () => '/voc-clusters',
};

const originalFetch = globalThis.fetch;
let postStatus = 201;

beforeEach(() => {
  postStatus = 201;
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (init?.method === 'POST') {
      return postStatus === 201
        ? new Response(
            JSON.stringify({
              id: ID,
              workspace_id: '20000000-0000-4000-8000-000000000001',
              display_id: 'CL-1',
              title: '새 클러스터',
              summary: null,
              status: 'confirmed',
              primary_managed_system_id: SYSTEM,
              created_by: '30000000-0000-4000-8000-000000000001',
              created_at: '2026-10-01T00:00:00Z',
              updated_at: '2026-10-01T00:00:00Z',
              member_count: 0,
            }),
            { status: 201, headers: { 'content-type': 'application/json' } },
          )
        : new Response(JSON.stringify({ error: { code: 'internal.unexpected', message: 'failed' } }), { status: postStatus, headers: { 'content-type': 'application/json' } });
    }
    if (href.includes('capability-scope')) {
      return new Response(JSON.stringify({ scope: { kind: 'all' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ items: [{ id: SYSTEM, name: 'Billing Ops', archived_at: null }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function mount() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  function Owner() {
    const [open, setOpen] = React.useState(true);
    return (
      <CreateClusterModal
        open={open}
        onClose={() => { onClose(); setOpen(false); }}
        onCreated={onCreated}
      />
    );
  }
  render(
    <HostSeamProvider value={seam}>
      <QueryClientProvider client={client}>
        <Owner />
      </QueryClientProvider>
    </HostSeamProvider>,
  );
  return { onClose, onCreated };
}

describe('CreateClusterModal unsent text (#4801)', () => {
  it('asks on cancel, Escape and reload when title or summary is typed, keeps on 계속 작성, discards once on 버리기', async () => {
    const { onClose } = mount();
    const title = screen.getByTestId('cluster-title-input');
    fireEvent.change(title, { target: { value: '결제 지연 묶음' } });

    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByTestId('create-cluster-cancel'));
    expect(asking()).toBeVisible();
    fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(asking()).toBeNull());
    expect(title).toHaveValue('결제 지연 묶음');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(title, { key: 'Escape' });
    expect(asking()).toBeVisible();
    fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name: '버리기' }));
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(reloadAsks()).toBe(false));
    expect(asking()).toBeNull();
  });

  it('does not ask when nothing or only whitespace is typed', () => {
    const { onClose } = mount();
    fireEvent.change(screen.getByTestId('cluster-title-input'), { target: { value: '   ' } });
    expect(reloadAsks()).toBe(false);
    fireEvent.click(screen.getByTestId('create-cluster-cancel'));
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not ask after a successful submit', async () => {
    const { onClose, onCreated } = mount();
    fireEvent.change(screen.getByTestId('cluster-title-input'), { target: { value: '새 클러스터' } });
    await waitFor(() => expect(screen.getByTestId('cluster-managed-system-select')).not.toBeDisabled());
    fireEvent.click(screen.getByRole('combobox', { name: '시스템' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Billing Ops' }));
    fireEvent.click(screen.getByTestId('create-cluster-submit'));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(ID, SYSTEM));
    expect(onClose).toHaveBeenCalledOnce();
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('keeps text and still asks after a passing error', async () => {
    postStatus = 500;
    mount();
    fireEvent.change(screen.getByTestId('cluster-title-input'), { target: { value: '실패 클러스터' } });
    await waitFor(() => expect(screen.getByTestId('cluster-managed-system-select')).not.toBeDisabled());
    fireEvent.click(screen.getByRole('combobox', { name: '시스템' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Billing Ops' }));
    fireEvent.click(screen.getByTestId('create-cluster-submit'));

    await screen.findByTestId('create-cluster-error');
    expect(screen.getByTestId('cluster-title-input')).toHaveValue('실패 클러스터');
    expect(reloadAsks()).toBe(true);
    fireEvent.click(screen.getByTestId('create-cluster-cancel'));
    expect(asking()).toBeVisible();
  });
});
