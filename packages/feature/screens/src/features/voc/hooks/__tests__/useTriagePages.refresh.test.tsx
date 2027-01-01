import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useTriagePages } from '../useTriagePages';

const apiClient = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/client', () => ({ apiClient }));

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
