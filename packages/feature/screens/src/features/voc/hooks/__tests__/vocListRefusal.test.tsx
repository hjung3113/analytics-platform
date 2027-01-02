import type { QueryClient } from '@tanstack/react-query';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTriagePages } from '../useTriagePages';
import { useVocListPages } from '../useVocListPages';

interface PendingCall {
  url: URL;
  tab: string | null;
  managedSystemId: string | null;
  cursor: string | null;
  view: string | null;
  signal: AbortSignal | undefined;
  resolve: (response: Response) => void;
  reject: (reason?: unknown) => void;
}

const MS_A = '10000000-0000-4000-8000-000000000001';
const MS_B = '10000000-0000-4000-8000-000000000002';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const row = (id: string, ms = MS_A) => ({
  id,
  display_id: `VOC-${id}`,
  title: `Title ${id}`,
  primary_managed_system_id: ms,
  analytics_area_id: null,
  reporter_id: 'actor-1',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high' as const,
  reporter_facing_status: 'received' as const,
  triage_state: 'untriaged' as const,
  source_context: 'direct_use' as const,
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  similar_count: 0,
});

const pageOf = (ids: string[], opts?: { cursor?: string; ms?: string }) =>
  json({
    items: ids.map((id) => row(id, opts?.ms)),
    page: opts?.cursor ? { has_more: true, cursor: opts.cursor } : { has_more: false },
  });

const forbidden = (ms?: string) =>
  json(
    {
      code: 'permission.denied',
      message: 'forbidden',
      ...(ms ? { requestable_permission: { permission: 'voc.read', managed_system_id: ms } } : {}),
    },
    403,
  );

let calls: PendingCall[];
let client: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function stubControllableFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
      return new Promise<Response>((resolve, reject) => {
        calls.push({
          url,
          tab: url.searchParams.get('tab'),
          managedSystemId: url.searchParams.get('managed_system_id'),
          cursor: url.searchParams.get('cursor'),
          view: url.searchParams.get('view'),
          signal: init?.signal ?? undefined,
          resolve,
          reject,
        });
      });
    }),
  );
}

const settle = async (ms = 30) => {
  await act(async () => {
    await new Promise((ok) => setTimeout(ok, ms));
  });
};

const respond = async (call: PendingCall | undefined, response: Response, waitMs = 30) => {
  expect(call).toBeDefined();
  await act(async () => {
    call?.resolve(response);
    await new Promise((ok) => setTimeout(ok, waitMs));
  });
};

beforeEach(() => {
  calls = [];
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  stubControllableFetch();
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  client.clear();
});

describe('triage list refusal (useTriagePages)', () => {
  async function overlap() {
    const hidden = renderHook(({ enabled }) => useTriagePages({ view: 'triage', tab: 'a', enabled }), {
      wrapper,
      initialProps: { enabled: true },
    });
    const hook = renderHook(({ tab }: { tab: string }) => useTriagePages({ view: 'triage', tab }), {
      wrapper,
      initialProps: { tab: 'b' },
    });
    await waitFor(() => expect(calls.map((c) => c.tab).sort()).toEqual(['a', 'b']));
    hidden.rerender({ enabled: false });
    const answerFirst = async (tab: string, response: Response) => {
      await act(async () => {
        calls.find((c) => c.tab === tab)?.resolve(response);
        await new Promise((ok) => setTimeout(ok, 30));
      });
    };
    const answerLast = async (tab: string, response: Response) => {
      await act(async () => {
        [...calls].reverse().find((c) => c.tab === tab)?.resolve(response);
        await new Promise((ok) => setTimeout(ok, 30));
      });
    };
    return { hook, hidden, answerFirst, answerLast };
  }

  it('B1: visible 403 first, older hidden 200 last shows no rows and reads fresh on switch', async () => {
    const { hook, answerFirst } = await overlap();
    await answerFirst('b', forbidden());
    expect(hook.result.current.isError).toBe(true);
    await answerFirst('a', pageOf(['old-a']));
    const before = calls.length;
    hook.rerender({ tab: 'a' });
    await settle();
    expect({
      rows: hook.result.current.data?.items.length ?? 0,
      newReads: calls.length - before,
    }).toEqual({ rows: 0, newReads: 1 });
  });

  it('B2: hidden 403 first, visible older 200 last asks the visible list again and ignores the older answer', async () => {
    const { hook, answerFirst } = await overlap();
    await answerFirst('a', forbidden());
    await answerFirst('b', pageOf(['old-b']));
    expect({
      rows: hook.result.current.data?.items.length ?? 0,
      reads: calls.length,
    }).toEqual({ rows: 0, reads: 3 });
  });

  it('B3: visible has rows, hidden 403 last clears and settles on the visible list own newest answer', async () => {
    const { hook, hidden, answerFirst, answerLast } = await overlap();
    await answerFirst('b', pageOf(['old-b']));
    expect(hook.result.current.data?.items.map((item) => item.id)).toEqual(['old-b']);
    await answerFirst('a', pageOf(['old-a']));
    hidden.rerender({ enabled: true });
    await act(async () => { void hidden.result.current.refetch(); });
    await answerLast('a', forbidden());
    expect(hook.result.current.data?.items.length ?? 0).toBe(0);
    await waitFor(() => expect(calls.filter((c) => c.tab === 'b')).toHaveLength(2));
    await answerLast('b', pageOf(['fresh-b']));
    expect(hook.result.current.isSuccess).toBe(true);
    expect(hook.result.current.data?.items.map((item) => item.id)).toEqual(['fresh-b']);
  });
});

describe('inbox list refusal (useVocListPages)', () => {
  async function overlapInbox() {
    onlineManager.setOnline(false);
    const hook = renderHook(
      ({ managedSystemId }: { managedSystemId: string }) =>
        useVocListPages({ view: 'inbox', managedSystemId, tab: 'untriaged' }),
      { wrapper, initialProps: { managedSystemId: MS_A } },
    );
    hook.rerender({ managedSystemId: MS_B });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls.map((c) => c.managedSystemId).sort()).toEqual([MS_A, MS_B]));
    const answerFirst = async (ms: string, response: Response) => {
      await act(async () => {
        calls.find((c) => c.managedSystemId === ms)?.resolve(response);
        await new Promise((ok) => setTimeout(ok, 30));
      });
    };
    const answerLast = async (ms: string, response: Response) => {
      await act(async () => {
        [...calls].reverse().find((c) => c.managedSystemId === ms)?.resolve(response);
        await new Promise((ok) => setTimeout(ok, 30));
      });
    };
    return { hook, answerFirst, answerLast };
  }

  it('B1 for inbox: visible 403 first, older hidden 200 last shows no rows and reads fresh on switch', async () => {
    const { hook, answerFirst } = await overlapInbox();
    await answerFirst(MS_B, forbidden(MS_B));
    expect(hook.result.current.isError).toBe(true);
    await answerFirst(MS_A, pageOf(['old-a'], { ms: MS_A }));
    const before = calls.filter((c) => c.url.pathname === '/vocs').length;
    hook.rerender({ managedSystemId: MS_A });
    await settle();
    const vocCalls = calls.filter((c) => c.url.pathname === '/vocs');
    expect({
      rows: hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0,
      newReads: vocCalls.length - before,
    }).toEqual({ rows: 0, newReads: 1 });
  });

  it('B2 for inbox: hidden 403 first, visible older 200 last asks the visible list again and ignores the older answer', async () => {
    const { hook, answerFirst } = await overlapInbox();
    await answerFirst(MS_A, forbidden(MS_A));
    await answerFirst(MS_B, pageOf(['old-b'], { ms: MS_B }));
    const vocCalls = calls.filter((c) => c.url.pathname === '/vocs');
    expect({
      rows: hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0,
      reads: vocCalls.length,
    }).toEqual({ rows: 0, reads: 3 });
  });

  it('B3 for inbox: visible has rows, hidden 403 last settles on the visible list own newest answer', async () => {
    const { hook, answerFirst, answerLast } = await overlapInbox();
    await answerFirst(MS_B, pageOf(['old-b'], { ms: MS_B }));
    expect(hook.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['old-b']);
    await answerFirst(MS_A, pageOf(['old-a'], { ms: MS_A }));
    await act(async () => {
      void client.getQueryCache().findAll({ queryKey: ['vocs', 'inbox'] }).find((query) => !query.isActive())?.fetch().catch(() => undefined);
    });
    await answerLast(MS_A, forbidden(MS_A));
    expect(hook.result.current.data?.pages.flatMap((p) => p.items).length ?? 0).toBe(0);
    await waitFor(() =>
      expect(calls.filter((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_B)).toHaveLength(2),
    );
    await answerLast(MS_B, pageOf(['fresh-b'], { ms: MS_B }));
    expect(hook.result.current.isSuccess).toBe(true);
    expect(hook.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['fresh-b']);
  });
});

describe('refused later triage page (useTriagePages)', () => {
  it('asks the first page once, shows its new answer, returns paging to not requested, and does not loop', async () => {
    const hook = renderHook(
      () => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned', enabled: true }),
      { wrapper },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['p1-a'], { cursor: 'c2' }), 20);
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['p1-a']);
    expect(hook.result.current.hasMore).toBe(true);

    act(() => hook.result.current.loadMore());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.cursor).toBe('c2');

    // Later page is refused -> first page is cleared and asked once; paging returns to not requested.
    await respond(calls[1], forbidden(MS_A), 30);
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]?.cursor).toBeNull();
    expect(hook.result.current.data).toBeUndefined();

    // First page answers 200 with a cursor: later page must NOT auto-fetch again.
    await respond(calls[2], pageOf(['p1-fresh'], { cursor: 'c2-fresh' }), 60);
    expect(hook.result.current.isSuccess).toBe(true);
    expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['p1-fresh']);
    expect(hook.result.current.hasMore).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('shows the first page own denial when both later page and re-asked first page return 403, without looping', async () => {
    const hook = renderHook(
      () => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned', enabled: true }),
      { wrapper },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['p1-a'], { cursor: 'c2' }), 20);
    act(() => hook.result.current.loadMore());
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls[1], forbidden(MS_A), 30);
    await waitFor(() => expect(calls).toHaveLength(3));
    await respond(calls[2], forbidden(MS_A), 60);
    expect(hook.result.current.isError).toBe(true);
    expect(hook.result.current.data).toBeUndefined();
    expect(calls).toHaveLength(3);
  });
});

describe('bounded requests for two visible lists of one family', () => {
  it('two visible triage lists that both answer 403 stop after one extra request each', async () => {
    const hA = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned' }), { wrapper });
    const hB = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_B, tab: 'unassigned' }), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(2));

    // A answers 403 first -> B is cleared and asked once.
    await respond(calls.find((c) => c.managedSystemId === MS_A), forbidden(MS_A), 30);
    await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(2));

    // B's new read also answers 403 -> A is already in error without data, so A is skipped.
    const bCalls = calls.filter((c) => c.managedSystemId === MS_B);
    await respond(bCalls.at(-1), forbidden(MS_B), 60);

    expect(hA.result.current.isError).toBe(true);
    expect(hB.result.current.isError).toBe(true);
    expect(calls.filter((c) => c.managedSystemId === MS_A)).toHaveLength(1);
    expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(2);
  });

  it('two visible inbox lists that both answer 403 stop after one extra request each', async () => {
    const hA = renderHook(() => useVocListPages({ view: 'inbox', managedSystemId: MS_A, tab: 'untriaged' }), { wrapper });
    const hB = renderHook(() => useVocListPages({ view: 'inbox', managedSystemId: MS_B, tab: 'untriaged' }), { wrapper });
    await waitFor(() => expect(calls.filter((c) => c.url.pathname === '/vocs')).toHaveLength(2));

    await respond(calls.find((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_A), forbidden(MS_A), 30);
    await waitFor(() =>
      expect(calls.filter((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_B)).toHaveLength(2),
    );

    const bCalls = calls.filter((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_B);
    await respond(bCalls.at(-1), forbidden(MS_B), 60);

    expect(hA.result.current.isError).toBe(true);
    expect(hB.result.current.isError).toBe(true);
    expect(calls.filter((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_A)).toHaveLength(1);
    expect(calls.filter((c) => c.url.pathname === '/vocs' && c.managedSystemId === MS_B)).toHaveLength(2);
  });
});

describe('offline-paused reads cleared on refusal', () => {
  it('shows no rows from before the refusal after reconnect', async () => {
    renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned' }), { wrapper });
    const hB = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_B, tab: 'unassigned' }), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls.find((c) => c.managedSystemId === MS_A), pageOf(['a1'], { ms: MS_A }), 10);
    await respond(calls.find((c) => c.managedSystemId === MS_B), pageOf(['b1'], { ms: MS_B }), 20);
    expect(hB.result.current.data?.items.map((i) => i.id)).toEqual(['b1']);

    // Go offline and start a refetch on A (in-flight) and B (paused offline).
    const beforePause = calls.length;
    const keyFor = (ms: string) => ({
      queryKey: ['vocs', 'triage', 'pages'] as const,
      predicate: (query: { queryKey: readonly unknown[] }) =>
        (query.queryKey[3] as { managedSystemId?: string } | undefined)?.managedSystemId === ms,
    });
    void client.refetchQueries(keyFor(MS_A));
    await waitFor(() => expect(calls.length).toBe(beforePause + 1));

    act(() => onlineManager.setOnline(false));
    void client.refetchQueries(keyFor(MS_B));
    await settle(20);
    expect(client.getQueryCache().findAll({ ...keyFor(MS_B), fetchStatus: 'paused' })).toHaveLength(1);

    // A's running read answers 403 while B is paused offline.
    await respond(calls.at(-1), forbidden(MS_A), 30);
    expect(hB.result.current.data).toBeUndefined();

    // Reconnect: B asks fresh and never shows b1.
    const bBeforeReconnect = calls.filter((c) => c.managedSystemId === MS_B).length;
    act(() => onlineManager.setOnline(true));
    await waitFor(() =>
      expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(bBeforeReconnect + 1),
    );
    expect(hB.result.current.data).toBeUndefined();

    const bCalls = calls.filter((c) => c.managedSystemId === MS_B);
    await respond(bCalls.at(-1), pageOf(['b2'], { ms: MS_B }), 20);
    expect(hB.result.current.data?.items.map((i) => i.id)).toEqual(['b2']);
  });
});

describe('placeholderData and keepPreviousData do not restore rows after refusal', () => {
  it('clears placeholder rows on an inbox list when a sibling read returns 403', async () => {
    const hA = renderHook(
      ({ q }: { q?: string }) =>
        useVocListPages({ view: 'inbox', managedSystemId: MS_A, tab: 'untriaged', ...(q !== undefined ? { q } : {}) }),
      { wrapper, initialProps: { q: 'first' } },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['row-1'], { ms: MS_A }), 20);
    expect(hA.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['row-1']);

    // Change q -> shows row-1 as placeholderData while fetching q=second.
    hA.rerender({ q: 'second' });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(hA.result.current.isPlaceholderData).toBe(true);
    expect(hA.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['row-1']);

    // A sibling inbox list returns 403 -> placeholder rows must disappear immediately.
    const hB = renderHook(() => useVocListPages({ view: 'inbox', managedSystemId: MS_B, tab: 'untriaged' }), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(3));
    await respond(calls[2], forbidden(MS_B), 30);
    expect(hA.result.current.data).toBeUndefined();
    expect(hA.result.current.isPlaceholderData).toBe(false);
    hB.unmount();
  });
});

describe('non-403 failures and my view stay isolated', () => {
  it.each([
    ['401', () => json({ code: 'auth.session_invalid', message: 'unauth' }, 401)],
    ['408', () => json({ code: 'timeout', message: 'timeout' }, 408)],
    ['429', () => json({ code: 'rate_limited', message: 'slow' }, 429)],
    ['503', () => json({ code: 'internal.unexpected', message: 'down' }, 503)],
    ['400', () => json({ code: 'validation.failed', message: 'bad' }, 400)],
    ['422', () => json({ code: 'validation.failed', message: 'bad' }, 422)],
  ])('%s on one triage list touches no other triage list', async (_label, makeFailure) => {
    const hA = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned' }), { wrapper });
    const hB = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_B, tab: 'unassigned' }), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls.find((c) => c.managedSystemId === MS_B), pageOf(['b1'], { ms: MS_B }), 20);
    expect(hB.result.current.data?.items.map((i) => i.id)).toEqual(['b1']);

    const bBefore = calls.filter((c) => c.managedSystemId === MS_B).length;
    await respond(calls.find((c) => c.managedSystemId === MS_A), makeFailure(), 30);
    // Resolve retry if any (408/429/503 retry once).
    const retryA = calls.filter((c) => c.managedSystemId === MS_A).slice(1);
    if (retryA.length > 0) {
      await respond(retryA[0], makeFailure(), 30);
    }

    expect(hA.result.current.isError).toBe(true);
    expect(hB.result.current.data?.items.map((i) => i.id)).toEqual(['b1']);
    expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(bBefore);
  });

  it('403 on view=my asks the other my list once more', async () => {
    const hMyA = renderHook(() => useVocListPages({ view: 'my', managedSystemId: MS_A }), { wrapper });
    const hMyB = renderHook(() => useVocListPages({ view: 'my', managedSystemId: MS_B }), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls.find((c) => c.managedSystemId === MS_B), pageOf(['my-b'], { ms: MS_B }), 20);
    expect(hMyB.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['my-b']);

    await respond(calls.find((c) => c.managedSystemId === MS_A), forbidden(MS_A), 30);
    expect(hMyA.result.current.isError).toBe(true);
    expect(hMyB.result.current.isError).toBe(false);
    const again = calls.filter((c) => c.managedSystemId === MS_B);
    expect(again).toHaveLength(2);
    await respond(again[1], pageOf(['my-b'], { ms: MS_B }), 40);
    expect(hMyB.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['my-b']);
  });
});

describe('[guard] C8: disabled list asks for itself once enabled', () => {
  it('[guard] C8: a disabled triage list receives no foreign error on sibling 403 and fetches once enabled', async () => {
    const hA = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned', enabled: true }), {
      wrapper,
    });
    const hB = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useTriagePages({ view: 'triage', managedSystemId: MS_B, tab: 'unassigned', enabled }),
      { wrapper, initialProps: { enabled: false } },
    );
    await waitFor(() => expect(calls).toHaveLength(1));

    // A answers 403 while B is disabled.
    await respond(calls[0], forbidden(MS_A), 30);
    expect(hA.result.current.isError).toBe(true);
    expect(hB.result.current.isError).toBe(false);
    expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(0);

    // Enable B -> B asks for MS_B and shows its own rows.
    hB.rerender({ enabled: true });
    await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(1));
    await respond(calls.find((c) => c.managedSystemId === MS_B), pageOf(['b-ok'], { ms: MS_B }), 20);
    expect(hB.result.current.isSuccess).toBe(true);
    expect(hB.result.current.data?.items.map((i) => i.id)).toEqual(['b-ok']);
  });
});

describe('placeholder continuity across ordinary GC and refusal', () => {
  function shortGcWrapper() {
    const shortClient = createFeatureQueryClient();
    shortClient.setDefaultOptions({ queries: { retryDelay: 1, gcTime: 10 } });
    return {
      shortClient,
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={shortClient}>{children}</QueryClientProvider>
      ),
    };
  }

  it('inbox keeps search placeholder rows after ordinary GC when no refusal occurred', async () => {
    const { shortClient, wrapper: shortWrapper } = shortGcWrapper();
    try {
      const hook = renderHook(
        ({ q }: { q: string }) => useVocListPages({ view: 'inbox', managedSystemId: MS_A, tab: 'untriaged', q }),
        { wrapper: shortWrapper, initialProps: { q: 'one' } },
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      await respond(calls[0], pageOf(['r1'], { ms: MS_A }), 20);
      expect(hook.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['r1']);

      hook.rerender({ q: 'two' });
      await waitFor(() => expect(calls).toHaveLength(2));
      // Wait for the unobserved q='one' query to be garbage-collected while q='two' is pending.
      await waitFor(() =>
        expect(shortClient.getQueryCache().findAll({ queryKey: ['vocs', 'inbox', 'pages'] })).toHaveLength(1),
      );

      hook.rerender({ q: 'three' });
      await waitFor(() => expect(calls).toHaveLength(3));
      expect(hook.result.current.isPlaceholderData).toBe(true);
      expect(hook.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['r1']);
    } finally {
      shortClient.clear();
    }
  });

  it('inbox drops placeholder rows from a GC-evicted source after a family refusal', async () => {
    const { shortClient, wrapper: shortWrapper } = shortGcWrapper();
    try {
      const hook = renderHook(
        ({ q }: { q: string }) => useVocListPages({ view: 'inbox', managedSystemId: MS_A, tab: 'untriaged', q }),
        { wrapper: shortWrapper, initialProps: { q: 'one' } },
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      await respond(calls[0], pageOf(['r1'], { ms: MS_A }), 20);

      hook.rerender({ q: 'two' });
      await waitFor(() => expect(calls).toHaveLength(2));
      await waitFor(() =>
        expect(shortClient.getQueryCache().findAll({ queryKey: ['vocs', 'inbox', 'pages'] })).toHaveLength(1),
      );

      const sibling = renderHook(
        () => useVocListPages({ view: 'inbox', managedSystemId: MS_B, tab: 'untriaged' }),
        { wrapper: shortWrapper },
      );
      await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(1));
      await respond(calls.find((c) => c.managedSystemId === MS_B), forbidden(MS_B), 30);

      hook.rerender({ q: 'three' });
      await settle(20);
      expect(hook.result.current.data).toBeUndefined();
      expect(hook.result.current.isPlaceholderData).toBe(false);
      sibling.unmount();
    } finally {
      shortClient.clear();
    }
  });

  it('triage keeps the shared pages across pin-only changes when no refusal occurred', async () => {
    const { shortClient, wrapper: shortWrapper } = shortGcWrapper();
    try {
      const hook = renderHook(
        ({ pinVocId }: { pinVocId: string }) =>
          useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned', pinVocId }),
        { wrapper: shortWrapper, initialProps: { pinVocId: 'pin-1' } },
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      await respond(calls[0], pageOf(['t1'], { ms: MS_A }), 20);
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1]?.url.searchParams.get('pin_voc_id')).toBe('pin-1');
      expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['t1']);

      hook.rerender({ pinVocId: 'pin-2' });
      await waitFor(() => expect(calls).toHaveLength(3));
      expect(calls[2]?.url.searchParams.get('pin_voc_id')).toBe('pin-2');
      expect(hook.result.current.data?.items.map((i) => i.id)).toEqual(['t1']);
    } finally {
      shortClient.clear();
    }
  });

  it('triage drops rows across pin changes after a family refusal', async () => {
    const { shortClient, wrapper: shortWrapper } = shortGcWrapper();
    try {
      const hook = renderHook(
        ({ pinVocId }: { pinVocId: string }) =>
          useTriagePages({ view: 'triage', managedSystemId: MS_A, tab: 'unassigned', pinVocId }),
        { wrapper: shortWrapper, initialProps: { pinVocId: 'pin-1' } },
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      await respond(calls[0], pageOf(['t1'], { ms: MS_A }), 20);

      const sibling = renderHook(
        () => useTriagePages({ view: 'triage', managedSystemId: MS_B, tab: 'unassigned' }),
        { wrapper: shortWrapper },
      );
      await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(1));
      await respond(calls.find((c) => c.managedSystemId === MS_B), forbidden(MS_B), 30);

      hook.rerender({ pinVocId: 'pin-3' });
      await settle(20);
      expect(hook.result.current.data).toBeUndefined();
      sibling.unmount();
    } finally {
      shortClient.clear();
    }
  });

  it('the clock does not decide: set back before a refusal it keeps no rows, and an answer in the same millisecond counts', async () => {
    const { shortClient, wrapper: shortWrapper } = shortGcWrapper();
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(2_000_000);
      const hook = renderHook(
        ({ q }: { q: string }) => useVocListPages({ view: 'inbox', managedSystemId: MS_A, tab: 'untriaged', q }),
        { wrapper: shortWrapper, initialProps: { q: 'one' } },
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      await respond(calls[0], pageOf(['r1'], { ms: MS_A }), 20);
      hook.rerender({ q: 'two' });
      await waitFor(() => expect(calls).toHaveLength(2));
      await waitFor(() =>
        expect(shortClient.getQueryCache().findAll({ queryKey: ['vocs', 'inbox', 'pages'] })).toHaveLength(1),
      );

      now.mockReturnValue(1_000_000);
      const sibling = renderHook(() => useVocListPages({ view: 'inbox', managedSystemId: MS_B, tab: 'untriaged' }), { wrapper: shortWrapper });
      await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(1));
      await respond(calls.find((c) => c.managedSystemId === MS_B), forbidden(MS_B), 30);
      hook.rerender({ q: 'three' });
      await settle(20);
      expect(hook.result.current.data).toBeUndefined();

      // The clock still stands on the refusal's millisecond.
      await respond(calls.at(-1), pageOf(['r3'], { ms: MS_A }), 20);
      expect(hook.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['r3']);
      hook.rerender({ q: 'four' });
      await settle(5);
      expect(hook.result.current.isPlaceholderData).toBe(true);
      sibling.unmount();
    } finally {
      now.mockRestore();
      shortClient.clear();
    }
  });
});

describe('leaving a list while its refusal settles', () => {
  it.each(['inbox', 'my'] as const)('%s: coming back asks again and shows no rows from before', async (view) => {
    const params = (ms: string) => ({ view, managedSystemId: ms, tab: view === 'my' ? 'all' : 'untriaged' }) as const;
    const hook = renderHook(({ ms }: { ms: string }) => useVocListPages(params(ms)), { wrapper, initialProps: { ms: MS_A } });
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['old'], { ms: MS_A }), 20);
    const query = client.getQueryCache().findAll({ queryKey: ['vocs', view, 'pages'] })[0];
    if (!query) throw new Error('no list query');
    act(() => void query.fetch());
    await waitFor(() => expect(calls).toHaveLength(2));

    // The last observer leaves in the very step in which the answer is dropped.
    const setState = query.setState.bind(query);
    let left = false;
    vi.spyOn(query, 'setState').mockImplementation((state, options) => {
      setState(state, options);
      if (left) return;
      left = true;
      hook.unmount();
    });
    await respond(calls[1], forbidden(MS_A), 30);
    expect(left).toBe(true);
    expect(query.state.data).toBeUndefined();

    const back = renderHook(() => useVocListPages(params(MS_A)), { wrapper });
    await waitFor(() => expect(calls.filter((c) => c.managedSystemId === MS_A)).toHaveLength(3));
    expect(back.result.current.data).toBeUndefined();
  });

  it.each([
    ['inbox', 'returns later'], ['inbox', 'returns in the same step'], ['my', 'returns later'], ['my', 'returns in the same step'],
  ] as const)('%s after a passing failure, and the person %s: no rows from before, and paging starts over', async (view, when) => {
    const params = { view, managedSystemId: MS_A, tab: view === 'my' ? 'all' : 'untriaged' } as const;
    const down = () => json({ code: 'service.unavailable', message: 'down' }, 503);
    const hook = renderHook(() => useVocListPages(params), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['old'], { ms: MS_A, cursor: 'c2' }), 20);
    act(() => void hook.result.current.fetchNextPage());
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls[1], down(), 20);
    await waitFor(() => expect(calls).toHaveLength(3));
    await respond(calls[2], down(), 20);
    expect(hook.result.current.data?.pages).toHaveLength(1);

    const query = client.getQueryCache().findAll({ queryKey: ['vocs', view, 'pages'] })[0];
    if (!query) throw new Error('no list query');
    act(() => void hook.result.current.fetchNextPage());
    await waitFor(() => expect(calls).toHaveLength(4));
    const setState = query.setState.bind(query);
    let back: { result: { current: ReturnType<typeof useVocListPages> } } | undefined;
    let left = false;
    vi.spyOn(query, 'setState').mockImplementation((state, options) => {
      setState(state, options);
      if (left) return;
      left = true;
      hook.unmount();
      if (when === 'returns in the same step') back = renderHook(() => useVocListPages(params), { wrapper });
    });
    await respond(calls[3], forbidden(MS_A), 30);
    expect(left).toBe(true);
    back ??= renderHook(() => useVocListPages(params), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(calls[4]?.cursor ?? null).toBeNull();
    expect(back.result.current.data).toBeUndefined();
    await respond(calls[4], pageOf(['new'], { ms: MS_A }), 30);
    expect(back.result.current.data?.pages.flatMap((p) => p.items).map((i) => i.id)).toEqual(['new']);
  });

  it.each([
    ['returns later'], ['returns in the same step'],
  ] as const)('triage first page after a passing failure, and the person %s: no rows from before', async (when) => {
    const params = { view: 'triage', managedSystemId: MS_A, tab: 'unassigned' } as const;
    const down = () => json({ code: 'service.unavailable', message: 'down' }, 503);
    const hook = renderHook(() => useTriagePages(params), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['old'], { ms: MS_A }), 20);
    act(() => void hook.result.current.refetch());
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls[1], down(), 20);
    await waitFor(() => expect(calls).toHaveLength(3));
    await respond(calls[2], down(), 20);
    expect(hook.result.current.data?.items).toHaveLength(1);

    const query = client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'] })[0];
    if (!query) throw new Error('no list query');
    act(() => void hook.result.current.refetch());
    await waitFor(() => expect(calls).toHaveLength(4));
    const setState = query.setState.bind(query);
    let back: { result: { current: ReturnType<typeof useTriagePages> } } | undefined;
    let left = false;
    vi.spyOn(query, 'setState').mockImplementation((state, options) => {
      setState(state, options);
      if (left) return;
      left = true;
      hook.unmount();
      if (when === 'returns in the same step') back = renderHook(() => useTriagePages(params), { wrapper });
    });
    await respond(calls[3], forbidden(MS_A), 30);
    expect(left).toBe(true);
    back ??= renderHook(() => useTriagePages(params), { wrapper });
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(back.result.current.data).toBeUndefined();
    await respond(calls[4], pageOf(['new'], { ms: MS_A }), 30);
    expect(back.result.current.data?.items.map((i) => i.id)).toEqual(['new']);
  });
});

describe('one refusal is one refusal', () => {
  it.each(['inbox', 'my', 'triage'] as const)('%s: counted once, shown once, and asked no further', async (view) => {
    const seen: string[] = [];
    const hook = renderHook(
      () => {
        const list = view === 'triage'
          ? useTriagePages({ view, managedSystemId: MS_A, tab: 'unassigned' })
          : useVocListPages({ view, managedSystemId: MS_A, tab: view === 'my' ? 'all' : 'untriaged' });
        if (seen.at(-1) !== list.status) seen.push(list.status);
        return list;
      },
      { wrapper },
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await respond(calls[0], pageOf(['r'], { ms: MS_A }), 20);
    act(() => void hook.result.current.refetch());
    await waitFor(() => expect(calls).toHaveLength(2));
    await respond(calls[1], forbidden(MS_A), 60);

    expect(seen).toEqual(['pending', 'success', 'error']);
    expect(client.getQueryCache().findAll({ queryKey: ['vocs', view] })[0]?.state).toMatchObject({
      status: 'error', data: undefined, errorUpdateCount: 1, fetchStatus: 'idle',
    });
    await settle(60);
    // Inbox also asks once whether access can be requested; that is no list read.
    expect(calls.filter((call) => call.view === view)).toHaveLength(2);
  });
});
