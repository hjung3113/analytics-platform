/** #4694: the rules a bulk change of the VOC creation mode keeps, whatever bar calls them. The assembled bar is tested in platform/systems. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VOC_CREATE_TARGETS_QUERY_KEY } from '../../../../lib/api/voc-create-targets';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { useVocPermissions, type VocMode } from '../useVocPermissions';

const P = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-000000000002';
const B = '00000000-0000-4000-8000-000000000003';
const OLD = '00000000-0000-4000-8000-000000000004';
const MISSING = '00000000-0000-4000-8000-000000000005';
const names: Record<string, string> = { [P]: '플랫폼', [A]: '생산 분석', [B]: '설비 점검', [OLD]: '이전 자료' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let modes: Record<string, VocMode>;
let archived: string[];
let admin: boolean;
let writes: { id: string; mode: VocMode; key: string }[];
let answer: ((id: string, mode: VocMode) => Response | Promise<Response> | null) | null;
let readFails: boolean;
beforeEach(() => {
  modes = { [P]: 'open', [A]: 'restricted', [B]: 'restricted', [OLD]: 'restricted' };
  archived = [OLD]; admin = true; writes = []; answer = null; readFails = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'PATCH') {
      const id = path.split('/').at(-1) ?? '';
      const mode = JSON.parse(String(init.body)).voc_create_mode as VocMode;
      writes.push({ id, mode, key: String((init.headers as Record<string, string>)['Idempotency-Key']) });
      const other = await answer?.(id, mode);
      if (other) return other;
      modes[id] = mode;
      return json({ id, voc_create_mode: mode });
    }
    if (path.includes('/me/permissions/check')) return json({ state: admin ? 'approved' : 'blocked_non_requestable', decision: { allow: admin } });
    if (path.includes('/permissions/grants')) return json({ items: [] });
    if (path.includes('/actors?')) return json({ actors: [] });
    if (path.includes('/managed-systems?')) {
      if (readFails) return json({ code: 'internal.unexpected', message: 'x' }, 500);
      const items = Object.keys(names).map(id => ({ id, name: names[id], external_key: id === P ? 'platform' : null, voc_create_mode: modes[id], archived_at: archived.includes(id) ? '2026-01-01T00:00:00Z' : null }));
      return json({ items, total: items.length });
    }
    return json({}, 500);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <HostSeamProvider value={{ canLink: () => false, Link: () => null, notifyError: () => {}, notifySuccess: () => {}, notify: () => 'n', dismiss: () => {}, useHere: () => '/' }}>{children}</HostSeamProvider>
  </QueryClientProvider>;
  const { result } = renderHook(() => useVocPermissions(), { wrapper });
  await waitFor(() => expect(result.current.ready).toBe(true));
  /** One run of the bar: each row asks `canSend`, then sends its prepared request. */
  const run = async (ids: string[], mode: VocMode) => {
    const { signal } = new AbortController();
    const outcomes: unknown[] = [];
    act(() => result.current.batch.onRunChange(signal));
    for (const id of ids) {
      const { canSend, prepare, send } = result.current.batch;
      const refusal = canSend(id);
      await act(async () => { outcomes.push(refusal ?? await send(prepare(id, mode), { signal, attempt: 'first' })); });
    }
    await act(async () => { result.current.batch.onRunChange(null); });
    return outcomes;
  };
  const undo = async (ids: string[]) => {
    let answered: unknown;
    await act(async () => { answered = await result.current.batch.undo?.(ids); });
    return answered;
  };
  return { client, result, run, undo };
}
const done = { kind: 'done' };

describe('bulk change', () => {
  it('reads the modes again once per run and neither sends nor counts a row that has the mode by then', async () => {
    const { run } = await setup();
    modes[B] = 'open'; // another admin, after this screen loaded
    const reads = () => vi.mocked(fetch).mock.calls.filter(([path]) => String(path).includes('/managed-systems?')).length;
    const before = reads();
    const { length } = writes;
    const outcomes = await run([A, B], 'open');
    expect(outcomes).toEqual([done, { kind: 'gone' }]);
    expect(writes.slice(length).map(write => write.id)).toEqual([A]);
    // One read for the run, one because the run invalidates the list.
    await waitFor(() => expect(reads() - before).toBe(2));
  });

  it.each([['the platform', P], ['an archived system', OLD], ['an unknown system', MISSING]])('never sends for %s', async (_name, id) => {
    const { result } = await setup();
    expect(result.current.batch.canSend(id)).toEqual(expect.stringContaining('수정할 수 없는'));
    const { signal } = new AbortController();
    const { prepare, send } = result.current.batch;
    let outcome: unknown;
    await act(async () => { outcome = await send(prepare(id, 'restricted'), { signal, attempt: 'first' }); });
    expect(outcome).toMatchObject({ kind: 'refused' });
    expect(writes).toEqual([]);
  });

  it('sends nothing when the current modes cannot be read', async () => {
    const { run } = await setup();
    readFails = true;
    const [outcome] = await run([A], 'open');
    expect(outcome).toMatchObject({ kind: 'refused', message: expect.stringContaining('현재 등록 모드를 확인하지 못했습니다') });
    expect(writes).toEqual([]);
  });

  it('sends nothing for a request approved before the admin right was lost', async () => {
    const { result } = await setup();
    const { prepare, send } = result.current.batch;
    const request = prepare(A, 'open');
    admin = false;
    await act(async () => { await result.current.refresh(); });
    let outcome: unknown;
    await act(async () => { outcome = await send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    expect(outcome).toMatchObject({ kind: 'refused' });
    expect(result.current.batch.canSend(A)).not.toBeNull();
    expect(writes).toEqual([]);
  });

  it.each([
    ['another mode', () => json({ id: A, voc_create_mode: 'restricted' }), { kind: 'refused', message: expect.stringContaining('다른 등록 모드') }],
    ['409', () => json({ code: 'conflict.idempotency_key_mismatch', message: 'x' }, 409), { kind: 'refused' }],
    ['500', () => json({ code: 'internal.unexpected', message: 'x' }, 500), { kind: 'unknown' }],
    ['no answer', () => Promise.reject(new TypeError('network')), { kind: 'unknown' }],
    ['429', () => new Response(JSON.stringify({ code: 'rate_limit.exceeded', message: 'x' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '7' } }), { kind: 'retry-after' }],
  ])('reports %s as not done', async (_name, reply, expected) => {
    const { run, result } = await setup();
    answer = reply;
    const [outcome] = await run([A], 'open');
    expect(outcome).toMatchObject(expected);
    expect(result.current.batch.undo).toBeUndefined();
  });

  it('confirms an unknown result with the same key', async () => {
    const { result } = await setup();
    const { prepare, send } = result.current.batch;
    const request = prepare(A, 'open');
    answer = (id, mode) => { modes[id] = mode; answer = null; return json({ code: 'internal.unexpected', message: 'x' }, 500); };
    await act(async () => { await send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    let outcome: unknown;
    await act(async () => { outcome = await send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    expect(outcome).toEqual(done);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.key).toBe(writes[0]?.key);
  });

  it('invalidates the create targets after a run and after its undo', async () => {
    const { client, run, undo } = await setup();
    const seed = () => client.setQueryData(VOC_CREATE_TARGETS_QUERY_KEY, [{ managed_system_id: A, allowed: true }]);
    const invalidated = () => client.getQueryState(VOC_CREATE_TARGETS_QUERY_KEY)?.isInvalidated;
    seed();
    await run([A], 'open');
    expect(invalidated()).toBe(true);
    seed();
    expect(invalidated()).toBe(false);
    await undo([A]);
    expect(invalidated()).toBe(true);
  });
});

describe('undo', () => {
  it('leaves a system someone else changed since and names it', async () => {
    const { run, undo } = await setup();
    await run([A, B], 'open');
    modes[A] = 'restricted';
    expect(await undo([A, B])).toEqual({ ok: true, value: null, undoneIds: [B], note: expect.stringContaining('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석') });
    expect(writes.filter(write => write.id === A)).toHaveLength(1);
    expect(modes).toMatchObject({ [A]: 'restricted', [B]: 'restricted' });
  });

  it('stays retryable for what failed, with the same key', async () => {
    const { run, undo } = await setup();
    await run([A, B], 'open');
    answer = id => id === B ? json({ code: 'permission.denied', message: 'x' }, 403) : null;
    expect(await undo([A, B])).toMatchObject({ ok: false, reason: 'conflict', detail: expect.stringContaining('설비 점검'), undoneIds: [A] });
    answer = null;
    expect(await undo([B])).toMatchObject({ ok: true, undoneIds: [B] });
    const keys = writes.filter(write => write.id === B && write.mode === 'restricted').map(write => write.key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('counts an undo whose answer was lost as restored once the server holds the old mode', async () => {
    const { run, undo } = await setup();
    await run([A], 'open');
    answer = (id, mode) => { modes[id] = mode; answer = null; return Promise.reject(new TypeError('network')); };
    expect(await undo([A])).toMatchObject({ ok: false, reason: 'unavailable', undoneIds: [] });
    expect(await undo([A])).toEqual({ ok: true, value: null, undoneIds: [A] });
  });

  it('sends nothing without the admin right', async () => {
    const { result, run, undo } = await setup();
    await run([A], 'open');
    admin = false;
    await act(async () => { await result.current.refresh(); });
    expect(await undo([A])).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(writes).toHaveLength(1);
  });

  it('is withdrawn for a system saved on its own afterwards', async () => {
    const { result, run, undo } = await setup();
    await run([A, B], 'open');
    act(() => result.current.change(A, { mode: 'restricted', people: [] }));
    await act(async () => { await result.current.save(A, false); });
    act(() => result.current.change(A, { mode: 'open', people: [] }));
    await act(async () => { await result.current.save(A, false); });
    const { length } = writes;
    expect(await undo([A, B])).toMatchObject({ ok: true, undoneIds: [B], note: expect.stringContaining('따로 저장해 되돌리지 않음: 생산 분석') });
    expect(writes.slice(length).map(write => write.id)).toEqual([B]);
    expect(result.current.batch.undo).toBeUndefined();
  });
});
