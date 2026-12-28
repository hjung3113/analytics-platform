import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { useVocPermissions, type VocMode } from '../useVocPermissions';

const P = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-000000000002';
const B = '00000000-0000-4000-8000-000000000003';
const OLD = '00000000-0000-4000-8000-000000000004';
const names: Record<string, string> = {
  [P]: '플랫폼',
  [A]: '생산 분석',
  [B]: '설비 점검',
  [OLD]: '이전 자료',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let modes: Record<string, VocMode>;
let updatedAt: Record<string, string>;
let tick: number;
let archived: string[];
let writes: {
  id: string;
  mode: VocMode;
  expectedUpdatedAt: string | undefined;
  key: string;
  signal: AbortSignal | null | undefined;
}[];
let hold: ((path: string, signal: AbortSignal | null | undefined) => Promise<void> | null) | null =
  null;

beforeEach(() => {
  modes = { [P]: 'open', [A]: 'restricted', [B]: 'restricted', [OLD]: 'restricted' };
  updatedAt = {
    [P]: '2026-11-01T00:00:01.000Z',
    [A]: '2026-11-01T00:00:01.000Z',
    [B]: '2026-11-01T00:00:01.000Z',
    [OLD]: '2026-11-01T00:00:01.000Z',
  };
  tick = 1;
  archived = [OLD];
  writes = [];
  hold = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === undefined || init.method === 'GET') {
        await hold?.(path, init?.signal);
      }
      if (init?.method === 'PATCH') {
        const id = path.split('/').at(-1) ?? '';
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        const mode = body.voc_create_mode as VocMode;
        const key = String((init.headers as Record<string, string>)['Idempotency-Key']);
        writes.push({
          id,
          mode,
          expectedUpdatedAt: body.expected_updated_at as string | undefined,
          key,
          signal: init.signal,
        });
        modes[id] = mode;
        tick += 1;
        updatedAt[id] = `2026-11-01T00:00:${String(tick).padStart(2, '0')}.000Z`;
        return json({ id, voc_create_mode: mode, updated_at: updatedAt[id] });
      }
      if (path.includes('/me/permissions/check')) {
        return json({ state: 'approved', decision: { allow: true } });
      }
      if (path.includes('/permissions/grants')) return json({ items: [] });
      if (path.includes('/actors?')) return json({ actors: [] });
      if (path.includes('/managed-systems?')) {
        const items = Object.keys(names).map((id) => ({
          id,
          name: names[id],
          external_key: id === P ? 'platform' : null,
          voc_create_mode: modes[id],
          updated_at: updatedAt[id],
          archived_at: archived.includes(id) ? '2026-01-01T00:00:00Z' : null,
        }));
        return json({ items, total: items.length });
      }
      return json({}, 500);
    }),
  );
});

afterEach(() => {
  hold = null;
  cleanup();
  vi.unstubAllGlobals();
});

async function setup() {
  const client = createFeatureQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <HostSeamProvider
        value={{
          canLink: () => false,
          Link: () => null,
          notifyError: () => {},
          notifySuccess: () => {},
          notify: () => 'n',
          dismiss: () => {},
          useHere: () => '/',
        }}
      >
        {children}
      </HostSeamProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useVocPermissions(), { wrapper });
  await waitFor(() => expect(result.current.ready).toBe(true));
  const run = async (ids: string[], mode: VocMode) => {
    const { signal } = new AbortController();
    const outcomes: unknown[] = [];
    act(() => result.current.batch.onRunChange(signal));
    for (const id of ids) {
      const { canSend, prepare, send } = result.current.batch;
      const refusal = canSend({ id });
      await act(async () => {
        outcomes.push(refusal ?? (await send(prepare(id, mode), { signal, attempt: 'first' })));
      });
    }
    await act(async () => {
      result.current.batch.onRunChange(null);
    });
    return outcomes;
  };
  return { client, result, run };
}

describe('useVocPermissions permission alignment', () => {
  it.each(['save', 'bulk'] as const)(
    '%s decides from the read it asked for when a permission answer changes meanwhile',
    async (action) => {
      const { client, result, run } = await setup();
      const point = ['permission-check', 'unrelated', 'x'];
      client.setQueryData(point, { state: 'approved', decision: { allow: true } });
      if (action === 'save') {
        act(() => result.current.change(A, { mode: 'open', people: [] }));
      }
      const release: Array<() => void> = [];
      hold = (path, signal) =>
        path.includes('/managed-systems?')
          ? new Promise((resolve, reject) => {
              release.push(resolve);
              signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
            })
          : null;

      // Another admin archives the system after this screen loaded.
      archived = [OLD, A];
      let ended!: Promise<unknown>;
      act(() => {
        ended = action === 'save' ? result.current.save(A, false) : run([A], 'open');
      });
      await waitFor(() => expect(release.length).toBe(1));

      act(() => {
        client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
      });

      const stop = setInterval(() => {
        for (const go of release) go();
      }, 20);
      await act(async () => {
        await ended;
      });
      clearInterval(stop);

      expect(writes).toEqual([]);
    },
  );
});
