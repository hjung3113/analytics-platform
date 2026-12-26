import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import { useListDenial } from '../../../../lib/cross-system/useListDenial';
import { useHostSeam, type HostSeam } from '../../../../lib/host/host-seam';
import { useTriagePages } from '../useTriagePages';
import { useVocList } from '../useVocList';
import { useVocListPages } from '../useVocListPages';

interface PendingCall {
  url: URL;
  tab: string | null;
  cursor: string | null;
  pin: string | null;
  resolve: (r: Response) => void;
  reject: (err: unknown) => void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const pageResponse = (id: string, page: { has_more: boolean; cursor?: string } = { has_more: false }) =>
  json({ items: [{ id, title: `Title ${id}` }], page });

const forbidden = () => json({ code: 'permission.denied', message: 'forbidden' }, 403);
const badRequest = () => json({ code: 'validation.invalid', message: 'bad request' }, 400);
const serverError = () => json({ code: 'internal.error', message: 'unavailable' }, 503);

const TEST_HOST: HostSeam = {
  canLink: () => true,
  Link: ({ to, children, ...rest }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useSearch: () => ({}),
  useNavigate: () => () => {},
  useHere: () => '/vocs',
  useTitle: () => undefined,
  notify: () => 'notice',
  dismiss: () => undefined,
  notifyError: () => {},
  notifySuccess: () => {},
};

let calls: PendingCall[];
let client: QueryClient;

beforeEach(() => {
  calls = [];
  client = new QueryClient();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (input: RequestInfo | URL) =>
        new Promise<Response>((resolve, reject) => {
          const url = new URL(input instanceof Request ? input.url : String(input), 'http://x');
          calls.push({
            url,
            tab: url.searchParams.get('tab'),
            cursor: url.searchParams.get('cursor'),
            pin: url.searchParams.get('pin_voc_id'),
            resolve,
            reject,
          });
        }),
    ),
  );
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  client.clear();
});

const queryWrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

const rootWrapper = ({ children }: { children: React.ReactNode }) => (
  <FeatureScreenRoot client={client} host={TEST_HOST}>
    {children}
  </FeatureScreenRoot>
);

async function settleCall(predicate: (c: PendingCall) => boolean, response: Response) {
  await act(async () => {
    const match = calls.find(predicate);
    match?.resolve(response);
    await new Promise((ok) => setTimeout(ok, 30));
  });
}

async function settleLastCall(predicate: (c: PendingCall) => boolean, response: Response) {
  await act(async () => {
    const match = [...calls].reverse().find(predicate);
    match?.resolve(response);
    await new Promise((ok) => setTimeout(ok, 30));
  });
}

describe('useVocList (triage) refusal state', () => {
  async function startOverlappingTabs() {
    onlineManager.setOnline(false);
    const hook = renderHook(({ tab }: { tab: string }) => useVocList({ view: 'triage', tab }), {
      wrapper: queryWrapper,
      initialProps: { tab: 'a' },
    });
    hook.rerender({ tab: 'b' });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls.map((c) => c.tab).sort()).toEqual(['a', 'b']));
    return hook;
  }

  it('case 1: visible 403 then hidden 200 requires a fresh request when switching back', async () => {
    const hook = await startOverlappingTabs();
    await settleCall((c) => c.tab === 'b', forbidden());
    expect(hook.result.current.isError).toBe(true);
    await settleCall((c) => c.tab === 'a', pageResponse('row-a'));
    const before = calls.length;
    hook.rerender({ tab: 'a' });
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 30));
    });
    expect({ rows: hook.result.current.data?.items.length ?? 0, newReads: calls.length - before }).toEqual({
      rows: 0,
      newReads: 1,
    });
  });

  it('case 2: hidden 403 then visible 200 leaves visible list in error state with no rows', async () => {
    const hook = await startOverlappingTabs();
    await settleCall((c) => c.tab === 'a', forbidden());
    await settleCall((c) => c.tab === 'b', pageResponse('row-b'));
    expect({
      rows: hook.result.current.data?.items.length ?? 0,
      status: hook.result.current.status,
      fetch: hook.result.current.fetchStatus,
      reads: calls.length,
    }).toEqual({ rows: 0, status: 'error', fetch: 'idle', reads: 2 });
  });

  it('case 3: visible rows then hidden 403 settles visible list as error and idle', async () => {
    const hook = await startOverlappingTabs();
    await settleCall((c) => c.tab === 'b', pageResponse('row-b'));
    expect(hook.result.current.data?.items.length).toBe(1);
    await settleCall((c) => c.tab === 'a', forbidden());
    expect({
      rows: hook.result.current.data?.items.length ?? 0,
      status: hook.result.current.status,
      fetch: hook.result.current.fetchStatus,
    }).toEqual({ rows: 0, status: 'error', fetch: 'idle' });
  });

  it('400 withdraws only its own request without clearing another cached tab', async () => {
    const hook = renderHook(({ tab }: { tab: string }) => useVocList({ view: 'triage', tab }), {
      wrapper: queryWrapper,
      initialProps: { tab: 'a' },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.tab === 'a', pageResponse('row-a'));
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['row-a']);

    hook.rerender({ tab: 'b' });
    await waitFor(() => expect(calls).toHaveLength(2));
    await settleCall((c) => c.tab === 'b', badRequest());
    expect(hook.result.current.isError).toBe(true);

    const before = calls.length;
    hook.rerender({ tab: 'a' });
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['row-a']);
    expect(calls.length).toBe(before);
  });

  it('transient failure keeps cached rows and pin-only retained page', async () => {
    const hook = renderHook(
      ({ pinVocId }: { pinVocId?: string }) =>
        useVocList({ view: 'triage', tab: 'a', ...(pinVocId !== undefined ? { pinVocId } : {}) }),
      { wrapper: queryWrapper, initialProps: { pinVocId: 'voc-1' } },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.pin === 'voc-1', pageResponse('voc-1'));
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['voc-1']);

    hook.rerender({ pinVocId: 'voc-2' });
    await waitFor(() => expect(calls.filter((c) => c.pin === 'voc-2')).toHaveLength(1));
    await settleLastCall((c) => c.pin === 'voc-2', serverError());
    // retry: 1 runs a second attempt on 503
    await waitFor(() => expect(calls.filter((c) => c.pin === 'voc-2')).toHaveLength(2), { timeout: 3000 });
    await settleLastCall((c) => c.pin === 'voc-2', serverError());

    await waitFor(() => expect(hook.result.current.fetchStatus).toBe('idle'));
    expect(hook.result.current.isError).toBe(true);
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['voc-1']);
  });

  it('403 clears the retained page of a pin-only change', async () => {
    const hook = renderHook(
      ({ pinVocId }: { pinVocId?: string }) =>
        useVocList({ view: 'triage', tab: 'a', ...(pinVocId !== undefined ? { pinVocId } : {}) }),
      { wrapper: queryWrapper, initialProps: { pinVocId: 'voc-1' } },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.pin === 'voc-1', pageResponse('voc-1'));
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['voc-1']);

    hook.rerender({ pinVocId: 'voc-2' });
    await waitFor(() => expect(calls).toHaveLength(2));
    await settleCall((c) => c.pin === 'voc-2', forbidden());

    expect(hook.result.current.isError).toBe(true);
    expect(hook.result.current.data).toBeUndefined();
    expect(hook.result.current.fetchStatus).toBe('idle');
  });

  it('repeated 403 stays within a bounded number of requests and drops overlapping reads of the same generation', async () => {
    const hook = renderHook(({ tab }: { tab: string }) => useVocList({ view: 'triage', tab }), {
      wrapper: queryWrapper,
      initialProps: { tab: 'a' },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.tab === 'a', forbidden());
    expect(calls).toHaveLength(1);
    expect(hook.result.current.isError).toBe(true);

    // Overlap two reads in the standing-refusal generation, then refuse the visible one again.
    onlineManager.setOnline(false);
    hook.rerender({ tab: 'b' });
    hook.rerender({ tab: 'c' });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls).toHaveLength(3));

    await settleLastCall((c) => c.tab === 'c', forbidden());
    expect(calls).toHaveLength(3);
    expect(hook.result.current.isError).toBe(true);

    // Late 200 from tab 'b' (started before the repeated refusal) is discarded.
    await settleLastCall((c) => c.tab === 'b', pageResponse('stale-b'));
    const beforeReturn = calls.length;
    hook.rerender({ tab: 'b' });
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 30));
    });
    expect(hook.result.current.data).toBeUndefined();
    expect(calls.length - beforeReturn).toBe(1);
  });

  it('recovers with fresh rows when access returns on retry', async () => {
    const hook = renderHook(() => useVocList({ view: 'triage', tab: 'a' }), { wrapper: queryWrapper });
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.tab === 'a', forbidden());
    expect(hook.result.current.isError).toBe(true);
    expect(hook.result.current.data).toBeUndefined();

    const refetchPromise = hook.result.current.refetch();
    await waitFor(() => expect(calls).toHaveLength(2));
    await settleLastCall((c) => c.tab === 'a', pageResponse('fresh-row'));
    await refetchPromise;

    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['fresh-row']);
  });
});

describe('useTriagePages load-more refusal state', () => {
  it('clears cached tabs and page one when load-more is refused while another tab read answers late', async () => {
    const hook = renderHook(({ tab }: { tab: string }) => useTriagePages({ view: 'triage', tab, enabled: true }), {
      wrapper: queryWrapper,
      initialProps: { tab: 'a' },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    await settleCall((c) => c.tab === 'a', pageResponse('a-1', { has_more: true, cursor: 'c-1' }));
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['a-1']);

    // Start an overlapping background read on tab 'b', then return to tab 'a' and trigger load-more.
    onlineManager.setOnline(false);
    hook.rerender({ tab: 'b' });
    hook.rerender({ tab: 'a' });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls.some((c) => c.tab === 'b')).toBe(true));

    act(() => hook.result.current.loadMore());
    await waitFor(() => expect(calls.some((c) => c.cursor === 'c-1')).toBe(true));

    // Load-more is refused with 403; tab 'b' resolves 200 afterwards.
    await settleCall((c) => c.cursor === 'c-1', forbidden());
    await settleCall((c) => c.tab === 'b', pageResponse('b-late'));

    expect(hook.result.current.isError).toBe(true);
    expect(hook.result.current.data).toBeUndefined();

    const before = calls.length;
    hook.rerender({ tab: 'b' });
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 30));
    });
    expect({ rows: hook.result.current.data?.items.length ?? 0, newReads: calls.length - before }).toEqual({
      rows: 0,
      newReads: 1,
    });
  });
});

describe.each(['inbox', 'my'] as const)('useVocListPages (%s) with FeatureScreenRoot refusal state', (view) => {
  function usePagesWithRootDenial(tab: string) {
    const { clearDeniedVocRead } = useHostSeam();
    const list = useVocListPages({ view, tab });
    useListDenial({
      error: list.error,
      managedSystemId: undefined,
      identity: list.keyHash,
      ...(view === 'inbox' ? { onDenied: () => clearDeniedVocRead?.(list.keyHash) } : {}),
    });
    return list;
  }

  async function startOverlappingPages() {
    onlineManager.setOnline(false);
    const hook = renderHook(({ tab }: { tab: string }) => usePagesWithRootDenial(tab), {
      wrapper: rootWrapper,
      initialProps: { tab: 'a' },
    });
    hook.rerender({ tab: 'b' });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls.map((c) => c.tab).sort()).toEqual(['a', 'b']));
    return hook;
  }

  it('case 1: visible 403 then hidden 200 requires a fresh request when switching back', async () => {
    const hook = await startOverlappingPages();
    await settleCall((c) => c.tab === 'b', forbidden());
    expect(hook.result.current.isError).toBe(true);
    await settleCall((c) => c.tab === 'a', pageResponse('row-a'));
    const before = calls.length;
    hook.rerender({ tab: 'a' });
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 30));
    });
    const rows = hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0;
    expect({ rows, newReads: calls.length - before }).toEqual({ rows: 0, newReads: 1 });
  });

  it('case 2: hidden 403 then visible 200 leaves visible list in error state with no rows', async () => {
    const hook = await startOverlappingPages();
    await settleCall((c) => c.tab === 'a', forbidden());
    await settleCall((c) => c.tab === 'b', pageResponse('row-b'));
    const rows = hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0;
    expect({
      rows,
      status: hook.result.current.status,
      fetch: hook.result.current.fetchStatus,
      reads: calls.length,
    }).toEqual({ rows: 0, status: 'error', fetch: 'idle', reads: 2 });
  });

  it('case 3: visible rows then hidden 403 settles visible list as error and idle', async () => {
    const hook = await startOverlappingPages();
    await settleCall((c) => c.tab === 'b', pageResponse('row-b'));
    expect(hook.result.current.data?.pages.flatMap((p) => p.items).length).toBe(1);
    await settleCall((c) => c.tab === 'a', forbidden());
    const rows = hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0;
    expect({
      rows,
      status: hook.result.current.status,
      fetch: hook.result.current.fetchStatus,
    }).toEqual({ rows: 0, status: 'error', fetch: 'idle' });
  });
});
