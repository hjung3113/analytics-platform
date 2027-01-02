import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useTriagePages } from '../useTriagePages';
import { ApiError } from '../../../../lib/api/types';

const apiClient = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/client', () => ({ apiClient }));

function pendingFailure() {
  let reject!: (reason: Error) => void;
  const promise = new Promise<never>((_resolve, fail) => { reject = fail; });
  return { promise, reject };
}

it('refreshes appended pages after a triage mutation invalidates VOC reads', async () => {
  let processed = false;
  apiClient.mockImplementation(async (_method: string, url: string) => ({ data: url.includes('cursor=')
    ? { items: processed ? [] : [{ id: 'later', title: 'Later row' }], page: { has_more: false } }
    : { items: [{ id: 'first', title: 'First row' }], page: { has_more: true, cursor: 'next' } },
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTriagePages({ view: 'triage', enabled: true }), { wrapper });
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first', 'later']));
  processed = true;
  await act(async () => { await client.invalidateQueries({ queryKey: ['vocs'] }); });
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']));
});

it('starts a fresh tail when returning to an invalidated context', async () => {
  let processed = false;
  apiClient.mockImplementation(async (_method: string, url: string) => {
    const query = new URL(url, 'https://example.test').searchParams;
    return { data: query.has('cursor')
      ? { items: processed ? [] : [{ id: 'later', title: 'Later row' }], page: { has_more: false } }
      : { items: [{ id: 'first', title: 'First row' }], page: { has_more: true, cursor: 'next' } } };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender } = renderHook(({ tab }) => useTriagePages({ view: 'triage', tab, enabled: true }), {
    wrapper, initialProps: { tab: 'unassigned' },
  });
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first', 'later']));
  act(() => rerender({ tab: 'high' }));
  processed = true;
  await act(async () => { await client.invalidateQueries({ queryKey: ['vocs'] }); });
  act(() => rerender({ tab: 'unassigned' }));
  expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']);
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.hasMore).toBe(true);
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.hasMore).toBe(false));
  expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']);
});

it('resets depth to page one when returning to a still-fresh cached context', async () => {
  apiClient.mockImplementation(async (_method: string, url: string) => {
    const query = new URL(url, 'https://example.test').searchParams;
    return { data: query.has('cursor')
      ? { items: [{ id: 'later', title: 'Later row' }], page: { has_more: false } }
      : { items: [{ id: 'first', title: 'First row' }], page: { has_more: true, cursor: 'next' } } };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender } = renderHook(({ tab }) => useTriagePages({ view: 'triage', tab, enabled: true }), {
    wrapper, initialProps: { tab: 'unassigned' },
  });
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.data?.items.map((item) => item.id)).toEqual(['first', 'later']));
  act(() => rerender({ tab: 'high' }));
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  act(() => rerender({ tab: 'unassigned' }));
  expect(result.current.data?.items.map((item) => item.id)).toEqual(['first']);
  expect(result.current.hasMore).toBe(true);
});

it('stops automatic continuation to depth when disabled while an intermediate page is in flight', async () => {
  const pending: Array<{ cursor: string | null; resolve: (value: unknown) => void }> = [];
  apiClient.mockImplementation((_method: string, url: string) => {
    const cursor = new URL(url, 'https://example.test').searchParams.get('cursor');
    return new Promise((resolve) => pending.push({ cursor, resolve }));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender } = renderHook(
    ({ enabled }) => useTriagePages({ view: 'triage', tab: 'unassigned', enabled }),
    { wrapper, initialProps: { enabled: true } },
  );
  await waitFor(() => expect(pending).toHaveLength(1));
  act(() => pending[0]?.resolve({ data: { items: [{ id: 'p1', title: 'P1' }], page: { has_more: true, cursor: '1:1' } } }));
  await waitFor(() => expect(result.current.data?.items.map((i) => i.id)).toEqual(['p1']));
  act(() => result.current.loadMore());
  await waitFor(() => expect(pending).toHaveLength(2));
  act(() => result.current.loadMore());
  // Disable while page 2 is still in flight.
  rerender({ enabled: false });
  act(() => pending[1]?.resolve({ data: { items: [{ id: 'p2', title: 'P2' }], page: { has_more: true, cursor: '1:2' } } }));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(pending.slice(2)).toHaveLength(0);
});

it.each(['cold retry', 'offline resume'] as const)('requires an enabled reader for a %s', async (schedule) => {
  const failure = pendingFailure();
  apiClient.mockReset().mockImplementationOnce(() => failure.promise).mockResolvedValue({
    data: { items: [], page: { has_more: false } },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const offline = schedule === 'offline resume';
  if (offline) onlineManager.setOnline(false);
  const { result, rerender, unmount } = renderHook(
    ({ enabled }) => useTriagePages({ view: 'triage', enabled }), { wrapper, initialProps: { enabled: true } },
  );
  try {
    await waitFor(() => {
      if (offline) expect(result.current.fetchStatus).toBe('paused');
      else expect(apiClient).toHaveBeenCalledTimes(1);
    });
    rerender({ enabled: false });
    if (offline) onlineManager.setOnline(true);
    else failure.reject(new Error('temporarily unavailable'));
    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(apiClient).toHaveBeenCalledTimes(offline ? 0 : 1);
  } finally {
    unmount();
    onlineManager.setOnline(true);
    client.clear();
  }
});

const listAnswer = (...ids: string[]) => ({
  data: { items: ids.map((id) => ({ id, title: id })), page: { has_more: false } },
});
const forbidden = () => new ApiError(403, { code: 'permission.denied', message: 'forbidden' });

it('does not send the selected read on reconnect after the reader selects a loaded row', async () => {
  apiClient.mockReset().mockResolvedValue(listAnswer('a'));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender, unmount } = renderHook(
    ({ pinVocId }) => useTriagePages({ view: 'triage', pinVocId }), { wrapper, initialProps: { pinVocId: 'a' } },
  );
  try {
    await waitFor(() => expect(result.current.data?.items.map(({ id }) => id)).toEqual(['a']));
    act(() => onlineManager.setOnline(false));
    rerender({ pinVocId: 'p' });
    const selected = client.getQueryCache().find({ queryKey: ['vocs', 'triage', 'selected'], exact: false, predicate: (query) => query.queryKey.at(-1) === 'p' });
    await waitFor(() => expect(selected?.state.fetchStatus).toBe('paused'));
    expect(apiClient).toHaveBeenCalledTimes(1);
    rerender({ pinVocId: 'a' });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(selected?.state.fetchStatus).toBe('idle'));
    expect(apiClient).toHaveBeenCalledTimes(1);
    expect(result.current.data?.items.map(({ id }) => id)).toEqual(['a']);
  } finally {
    unmount();
    onlineManager.setOnline(true);
    client.clear();
  }
});

it('aborts a held selected read when the base supplies its row', async () => {
  const held = pendingFailure();
  apiClient.mockReset().mockResolvedValueOnce(listAnswer('a')).mockImplementationOnce(() => held.promise)
    .mockResolvedValue(listAnswer('p', 'a'));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTriagePages({ view: 'triage', pinVocId: 'p' }), { wrapper });
  await waitFor(() => expect(apiClient).toHaveBeenCalledTimes(2));
  const signal = apiClient.mock.calls[1]?.[2].signal as AbortSignal;
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'a']));
  await act(async () => { held.reject(forbidden()); });
  expect(signal.aborted).toBe(true);
  expect(result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'a']);
  expect(apiClient).toHaveBeenCalledTimes(3);
});

it('asks for an omitted selection on a new visit without disturbing the base', async () => {
  let omit = true;
  apiClient.mockReset().mockImplementation(async (_method: string, url: string) => {
    if (!url.includes('pin_voc_id=')) return listAnswer('a');
    return omit ? listAnswer('a') : listAnswer('p');
  });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const visit = () => renderHook(() => useTriagePages({ view: 'triage', pinVocId: 'p' }), { wrapper });
  const first = visit();
  await waitFor(() => expect(apiClient.mock.calls.some(([, url]) => url.includes('pin_voc_id='))).toBe(true));
  await waitFor(() => expect(first.result.current.selectionRead?.outcome).toBe('answered'));
  expect(first.result.current.data?.items.map(({ id }) => id)).toEqual(['a']);
  first.unmount();
  omit = false;
  const second = visit();
  await waitFor(() => expect(second.result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'a']));
  expect(apiClient.mock.calls.map(([, url]) => url.includes('pin_voc_id='))).toEqual([false, true, true]);
});

it('settles one base queue even when another scope fails its invalidated read', async () => {
  let failing = false;
  apiClient.mockReset().mockImplementation(async (_method: string, url: string) => {
    if (failing && url.includes('tab=high')) throw new Error('other scope unavailable');
    return listAnswer('a');
  });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const other = renderHook(() => useTriagePages({ view: 'triage', tab: 'high' }), { wrapper });
  const { result } = renderHook(() => useTriagePages({ view: 'triage', tab: 'untriaged', pinVocId: 'p' }), { wrapper });
  await waitFor(() => expect(apiClient).toHaveBeenCalledTimes(3));
  failing = true;
  await act(async () => { await client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
  await waitFor(() => expect(other.result.current.isError).toBe(true));
  expect(result.current.markedStale).toBe(false);
});

it('withdraws a cached selection when its base read is refused', async () => {
  apiClient.mockReset().mockResolvedValueOnce(listAnswer('a')).mockResolvedValueOnce(listAnswer('p'))
    .mockRejectedValueOnce(forbidden()).mockResolvedValueOnce(listAnswer('p')).mockResolvedValueOnce(listAnswer('new-base')).mockResolvedValueOnce(listAnswer('p'));
  const client = createFeatureQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTriagePages({ view: 'triage', pinVocId: 'p' }), { wrapper });
  await waitFor(() => expect(result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'a']));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(client.getQueriesData({ queryKey: ['vocs', 'triage', 'selected'] }).every(([, data]) => data === undefined)).toBe(true);
  // The selection was asked again at once, and ended with the list it belongs to.
  expect(apiClient).toHaveBeenCalledTimes(4);
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'new-base']));
  expect(apiClient).toHaveBeenCalledTimes(6);
});

it('keeps a shared cold retry when another reader is still enabled', async () => {
  const held = pendingFailure();
  apiClient.mockReset().mockImplementationOnce(() => held.promise).mockResolvedValue(listAnswer('a'));
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const visit = () => renderHook(({ enabled }) => useTriagePages({ view: 'triage', enabled }), { wrapper, initialProps: { enabled: true } });
  const first = visit();
  const second = visit();
  await waitFor(() => expect(apiClient).toHaveBeenCalledTimes(1));
  first.rerender({ enabled: false });
  await act(async () => { held.reject(new Error('temporarily unavailable')); });
  await waitFor(() => expect(second.result.current.data?.items.map(({ id }) => id)).toEqual(['a']));
  expect(apiClient).toHaveBeenCalledTimes(2);
});

it('keeps a shared selected request alive for the reader still waiting for that row', async () => {
  let answerPin!: (answer: ReturnType<typeof listAnswer>) => void;
  const pin = new Promise<ReturnType<typeof listAnswer>>((resolve) => { answerPin = resolve; });
  apiClient.mockReset().mockResolvedValueOnce(listAnswer('a')).mockImplementationOnce(() => pin);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const initialProps: { selected: string | undefined } = { selected: 'p' };
  const visit = () => renderHook(
    ({ selected }) => useTriagePages({
      view: 'triage', ...(selected === undefined ? {} : { pinVocId: selected }),
    }),
    { wrapper, initialProps },
  );
  const first = visit();
  const second = visit();
  await waitFor(() => expect(apiClient).toHaveBeenCalledTimes(2));
  const signal = apiClient.mock.calls[1]?.[2].signal as AbortSignal;
  first.rerender({ selected: undefined });
  expect(signal.aborted).toBe(false);
  await act(async () => { answerPin(listAnswer('p')); });
  await waitFor(() => expect(second.result.current.data?.items.map(({ id }) => id)).toEqual(['p', 'a']));
  expect(first.result.current.data?.items.map(({ id }) => id)).toEqual(['a']);
  expect(apiClient).toHaveBeenCalledTimes(2);
});
