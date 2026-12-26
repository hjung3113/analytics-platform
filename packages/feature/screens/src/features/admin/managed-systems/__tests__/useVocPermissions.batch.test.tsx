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
let updatedAt: Record<string, string>;
let tick: number;
let archived: string[];
let admin: boolean;
let writes: { id: string; mode: VocMode; expectedUpdatedAt: string | undefined; key: string; signal: AbortSignal | null | undefined }[];
let answer: ((id: string, mode: VocMode, body: Record<string, unknown>, key: string, signal?: AbortSignal | null) => Response | Promise<Response> | null) | null;
let readFails: boolean;
beforeEach(() => {
  modes = { [P]: 'open', [A]: 'restricted', [B]: 'restricted', [OLD]: 'restricted' };
  updatedAt = { [P]: '2026-11-01T00:00:01.000Z', [A]: '2026-11-01T00:00:01.000Z', [B]: '2026-11-01T00:00:01.000Z', [OLD]: '2026-11-01T00:00:01.000Z' };
  tick = 1;
  archived = [OLD]; admin = true; writes = []; answer = null; readFails = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'PATCH') {
      const id = path.split('/').at(-1) ?? '';
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const mode = body.voc_create_mode as VocMode;
      const key = String((init.headers as Record<string, string>)['Idempotency-Key']);
      writes.push({ id, mode, expectedUpdatedAt: body.expected_updated_at as string | undefined, key, signal: init.signal });
      const other = await answer?.(id, mode, body, key, init.signal);
      if (other) return other;
      modes[id] = mode;
      tick += 1;
      updatedAt[id] = `2026-11-01T00:00:${String(tick).padStart(2, '0')}.000Z`;
      return json({ id, voc_create_mode: mode, updated_at: updatedAt[id] });
    }
    if (path.includes('/me/permissions/check')) return json({ state: admin ? 'approved' : 'blocked_non_requestable', decision: { allow: admin } });
    if (path.includes('/permissions/grants')) return json({ items: [] });
    if (path.includes('/actors?')) return json({ actors: [] });
    if (path.includes('/managed-systems?')) {
      if (readFails) return json({ code: 'internal.unexpected', message: 'x' }, 500);
      const items = Object.keys(names).map(id => ({ id, name: names[id], external_key: id === P ? 'platform' : null, voc_create_mode: modes[id], updated_at: updatedAt[id], archived_at: archived.includes(id) ? '2026-01-01T00:00:00Z' : null }));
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
      const refusal = canSend({ id });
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
    expect(result.current.batch.canSend({ id })).toEqual(expect.stringContaining('수정할 수 없는'));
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
    expect(result.current.batch.canSend({ id: A })).not.toBeNull();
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

  // C6: expected_updated_at in prepare/send, fresh-list check, no-op updated_at, 409 conflict.stale_write
  it('sends expected_updated_at from prepare and stops with gone + staleNotice when the fresh list has a newer updated_at', async () => {
    const { result } = await setup();
    const request = result.current.batch.prepare(A, 'open');
    expect((request as { expectedUpdatedAt?: string }).expectedUpdatedAt).toBe('2026-11-01T00:00:01.000Z');
    updatedAt[A] = '2026-11-01T00:00:09.000Z';
    const { signal } = new AbortController();
    act(() => result.current.batch.onRunChange(signal));
    let outcome: unknown;
    await act(async () => { outcome = await result.current.batch.send(request, { signal, attempt: 'first' }); });
    await act(async () => { result.current.batch.onRunChange(null); });
    expect(outcome).toEqual({ kind: 'gone' });
    expect(writes).toEqual([]);
    expect((result.current.batch as { staleNotice?: string | null }).staleNotice).toContain('다른 사람이 먼저 바꿈');
    expect((result.current.batch as { staleNotice?: string | null }).staleNotice).toContain('생산 분석');
  });

  it('does not count a 200 answer whose updated_at equals expected_updated_at for undo', async () => {
    const { result, run } = await setup();
    answer = (id, mode) => json({ id, voc_create_mode: mode, updated_at: updatedAt[id] });
    const [outcome] = await run([A], 'open');
    expect(outcome).toEqual({ kind: 'gone' });
    expect(result.current.batch.undo).toBeUndefined();
  });

  it.each(['conflict.stale_write', 'conflict.record_archived'])('treats 409 %s as gone (not failed) and names the system in staleNotice', async code => {
    const { result, run } = await setup();
    answer = () => json({ code, message: 'changed' }, 409);
    const [outcome] = await run([A], 'open');
    expect(outcome).toEqual({ kind: 'gone' });
    expect((result.current.batch as { staleNotice?: string | null }).staleNotice).toContain('다른 사람이 먼저 바꿈');
    expect((result.current.batch as { staleNotice?: string | null }).staleNotice).toContain('생산 분석');
    expect(result.current.batch.undo).toBeUndefined();
  });

  // C7: after-unknown 4xx proof rules
  it('keeps after-unknown as unknown on 403 permission.denied instead of treating it as refused', async () => {
    const { result } = await setup();
    const request = result.current.batch.prepare(A, 'open');
    answer = () => json({ code: 'internal.unexpected', message: 'x' }, 500);
    await act(async () => { await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    answer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    expect(outcome).toMatchObject({ kind: 'unknown' });
  });

  it('settles after-unknown as changed by someone else on 409 conflict.record_archived', async () => {
    const { result } = await setup();
    const request = result.current.batch.prepare(A, 'open');
    answer = () => json({ code: 'internal.unexpected', message: 'x' }, 500);
    await act(async () => { await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    answer = () => json({ code: 'conflict.record_archived', message: 'archived' }, 409);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    expect(outcome).toEqual({ kind: 'gone' });
    expect(result.current.batch.staleNotice).toContain('생산 분석');
  });

  // C8: abort signal, boundary check before cache write, monotonic updated_at
  it('passes the abort signal to PATCH and does not write a late answer into cache after boundary changes', async () => {
    const { client, result } = await setup();
    const controller = new AbortController();
    const request = result.current.batch.prepare(A, 'open');
    let resolvePatch!: (res: Response) => void;
    answer = () => new Promise<Response>(resolve => { resolvePatch = resolve; });
    const pending = result.current.batch.send(request, { signal: controller.signal, attempt: 'first' });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.signal).toBe(controller.signal);
    // Simulate admin permission loss / session change before late answer arrives.
    admin = false;
    await act(async () => { await result.current.refresh(); });
    await act(async () => {
      resolvePatch(json({ id: A, voc_create_mode: 'open', updated_at: '2026-11-01T00:00:55.000Z' }));
      await pending;
    });
    const cached = client.getQueryData<{ id: string; voc_create_mode: string; updated_at: string }[]>(['managed-systems', 'voc-permissions']);
    expect(cached?.find(s => s.id === A)?.voc_create_mode).toBe('restricted');
  });

  it('never lets an older updated_at from a replay replace a newer updated_at in the shared cache', async () => {
    const { client, result } = await setup();
    const request = result.current.batch.prepare(A, 'open');
    answer = () => json({ code: 'internal.unexpected', message: 'x' }, 500);
    await act(async () => { await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    // Another admin updated A to restricted at T9, and the cache already has T9.
    modes[A] = 'restricted';
    updatedAt[A] = '2026-11-01T00:00:09.000Z';
    await act(async () => { await result.current.refresh(); });
    // Re-asking with the same key replays the earlier T2 response from our first write.
    answer = () => json({ id: A, voc_create_mode: 'open', updated_at: '2026-11-01T00:00:02.000Z' });
    await act(async () => { await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    const cached = client.getQueryData<{ id: string; voc_create_mode: string; updated_at: string }[]>(['managed-systems', 'voc-permissions']);
    expect(cached?.find(s => s.id === A)).toMatchObject({ voc_create_mode: 'restricted', updated_at: '2026-11-01T00:00:09.000Z' });
  });

  it('#4801 5: uses unconfirmed wording for unknown rows (5xx and non-proving after-unknown) while keeping mapped error for confirmed 4xx and blocked reasons', async () => {
    const { result } = await setup();
    const request = result.current.batch.prepare(A, 'open');

    // 5xx -> unknown with unconfirmed wording.
    answer = () => json({ code: 'internal.unexpected', message: 'boom' }, 500);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'first' }); });
    expect(outcome).toEqual({ kind: 'unknown', message: '저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.' });

    // Non-proving after-unknown (403) -> unknown with unconfirmed wording.
    answer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    await act(async () => { outcome = await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    expect(outcome).toEqual({ kind: 'unknown', message: '저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.' });

    // Confirmed 4xx refusal -> refused with mapped error (NOT unconfirmed wording).
    answer = () => json({ code: 'validation.failed', message: 'bad' }, 422);
    await act(async () => { outcome = await result.current.batch.send(result.current.batch.prepare(B, 'open'), { signal: new AbortController().signal, attempt: 'first' }); });
    expect(outcome).toMatchObject({ kind: 'refused' });
    expect((outcome as { message: string }).message).not.toBe('저장됐는지 확인하지 못했습니다. 결과를 확인해 주세요.');

    // Page-refused after-unknown (read failed -> blocked(UNREAD)) keeps its own reason.
    readFails = true;
    await act(async () => { outcome = await result.current.batch.send(request, { signal: new AbortController().signal, attempt: 'after-unknown' }); });
    expect(outcome).toEqual({ kind: 'unknown', message: '시스템의 현재 등록 모드를 확인하지 못했습니다.' });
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

  it('confirms an undo whose answer was lost by resending the same key, never by seeing the old mode in the list', async () => {
    const { run, undo } = await setup();
    await run([A], 'open');
    const appliedAt = updatedAt[A];
    // First undo answer is lost; suppose another admin independently changed A to restricted at a later timestamp,
    // so the list shows 'restricted' even though our undo did not commit!
    answer = () => Promise.reject(new TypeError('network'));
    expect(await undo([A])).toMatchObject({ ok: false, reason: 'unavailable', undoneIds: [] });
    const undoKey = writes.at(-1)?.key;
    expect(writes.at(-1)?.expectedUpdatedAt).toBe(appliedAt);
    modes[A] = 'restricted';
    updatedAt[A] = '2026-11-01T00:00:50.000Z';
    // Re-asking with the same key hits 409 conflict.stale_write -> proves our undo did NOT commit and someone else changed it!
    answer = () => json({ code: 'conflict.stale_write', message: 'changed' }, 409);
    const res = await undo([A]);
    expect(writes.at(-1)?.key).toBe(undoKey);
    expect(writes.at(-1)?.expectedUpdatedAt).toBe(appliedAt);
    expect(res).toMatchObject({ ok: true, undoneIds: [], note: expect.stringContaining('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석') });
  });

  it('undo sends this run returned updated_at as expected_updated_at and does not undo a system with 409 conflict.stale_write', async () => {
    const { run, undo } = await setup();
    await run([A, B], 'open');
    const appliedAtA = updatedAt[A];
    const appliedAtB = updatedAt[B];
    answer = id => id === A ? json({ code: 'conflict.stale_write', message: 'changed' }, 409) : null;
    const res = await undo([A, B]);
    expect(res).toMatchObject({ ok: true, undoneIds: [B], note: expect.stringContaining('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석') });
    const undoWrites = writes.filter(w => w.mode === 'restricted');
    expect(undoWrites.find(w => w.id === A)?.expectedUpdatedAt).toBe(appliedAtA);
    expect(undoWrites.find(w => w.id === B)?.expectedUpdatedAt).toBe(appliedAtB);
  });

  it('sends the version each row was approved at, and undo sends nothing for a system that kept the mode but changed since', async () => {
    const { run, undo } = await setup();
    await run([A, B], 'open');
    expect(writes.map(write => write.expectedUpdatedAt)).toEqual(['2026-11-01T00:00:01.000Z', '2026-11-01T00:00:01.000Z']);
    updatedAt[A] = '2026-11-01T00:00:30.000Z';
    expect(await undo([A, B])).toMatchObject({ ok: true, undoneIds: [B], note: expect.stringContaining('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석') });
    expect(writes.slice(2).map(write => write.id)).toEqual([B]);
  });

  it('leaves a system archived since to whoever archived it, before and during the undo', async () => {
    const { run, undo } = await setup();
    await run([A, B], 'open');
    archived.push(A); updatedAt[A] = '2026-11-01T00:00:30.000Z';
    answer = () => json({ code: 'conflict.record_archived', message: 'archived' }, 409);
    expect(await undo([A, B])).toMatchObject({ ok: true, undoneIds: [], note: expect.stringContaining('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석, 설비 점검') });
    expect(writes.slice(2).map(write => write.id)).toEqual([B]);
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
