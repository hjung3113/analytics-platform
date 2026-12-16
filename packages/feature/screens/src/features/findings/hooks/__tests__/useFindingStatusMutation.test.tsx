import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';
import { configureApiClient } from '../../../../lib/api/client';
import { populatedFinding } from '../../../../test/fixtures/finding-detail';
import { useFindingStatusMutation } from '../useFindingStatusMutation';

const id = '00000000-0000-4000-8000-000000000001';
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function deferResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(finish => { resolve = finish; });
  return { promise, resolve };
}

it('accepts metadata without replacing the Finding detail cache', async () => {
  const metadata = { id, updated_at: '2026-11-15T00:00:00.000Z' };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(metadata), { status: 200 })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const original = { id, title: 'Synthetic cached Finding' };
  client.setQueryData(['finding', id], original);
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useFindingStatusMutation({ findingId: id, idempotencyKey: id }), { wrapper });
  await act(async () => { expect(await result.current.mutateAsync({ status: 'not_actionable' })).toEqual(metadata); });
  expect(client.getQueryData(['finding', id])).toEqual(original);
});

it.each([true, false])('settles a status save across remount (same session: %s)', async sameSession => {
  const write = deferResponse();
  const fetch = vi.fn(() => write.promise);
  vi.stubGlobal('fetch', fetch);
  let current = true;
  configureApiClient({ basePath: '/api/features', isSessionCurrent: () => current });
  const client = new QueryClient();
  const findingId = populatedFinding.id;
  const detailKey = ['finding', findingId];
  const refreshKeys = [['findings'], ['nav-counts'], ['recovery'], ['dashboard-summary'], ['progress-notes', 'finding', findingId]];
  const onSuccess = vi.fn();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const mount = () => renderHook(() => useFindingStatusMutation({ findingId, idempotencyKey: id, onSuccess }), { wrapper });
  const original = mount();
  const pending = original.result.current.mutateAsync({ status: 'not_actionable' });
  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    original.unmount();
    if (!sameSession) {
      current = false;
      client.clear();
    }
    configureApiClient({ basePath: '/api/features', isSessionCurrent: sameSession ? () => current : () => true });
    mount();
    client.setQueryData(detailKey, populatedFinding);
    for (const key of refreshKeys) client.setQueryData(key, []);

    const updated = { ...populatedFinding, status: 'not_actionable' };
    await act(async () => {
      write.resolve(Response.json(updated));
      await pending;
    });
    expect(client.getQueryData(detailKey)).toEqual(sameSession ? updated : populatedFinding);
    for (const key of [detailKey, ...refreshKeys]) {
      expect(client.getQueryState(key)?.isInvalidated, key.join('/')).toBe(sameSession);
    }
    expect(onSuccess).toHaveBeenCalledTimes(sameSession ? 1 : 0);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    configureApiClient({ basePath: '' });
  }
});

it.each([
  { status: 403, sameSession: false },
  { status: 401, sameSession: false },
  { status: 403, sameSession: true },
  { status: 401, sameSession: true },
])('routes a $status status save failure (same session: $sameSession)', async ({ status, sameSession }) => {
  const write = deferResponse();
  const fetch = vi.fn(() => write.promise);
  vi.stubGlobal('fetch', fetch);
  const onSessionLost = vi.fn();
  let current = true;
  configureApiClient({ basePath: '/api/features', onUnauthorized: onSessionLost, isSessionCurrent: () => current });
  const client = new QueryClient();
  const onError = vi.fn();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const original = renderHook(() => useFindingStatusMutation({ findingId: id, idempotencyKey: id, onError }), { wrapper });
  const pending = original.result.current.mutateAsync({ status: 'not_actionable' });
  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const replacementLost = vi.fn();
    if (!sameSession) {
      original.unmount();
      current = false;
      client.clear();
      configureApiClient({ basePath: '/api/features', onUnauthorized: replacementLost, isSessionCurrent: () => true });
    }

    await act(async () => {
      write.resolve(Response.json({ code: 'permission.denied', message: 'Synthetic denial' }, { status }));
      await expect(pending).rejects.toMatchObject({ status });
    });
    expect(replacementLost).not.toHaveBeenCalled();
    expect(onSessionLost).toHaveBeenCalledTimes(sameSession && status === 401 ? 1 : 0);
    expect(onError).toHaveBeenCalledTimes(sameSession ? 1 : 0);
  } finally {
    configureApiClient({ basePath: '' });
  }
});
