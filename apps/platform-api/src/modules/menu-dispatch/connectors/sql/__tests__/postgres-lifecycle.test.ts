import { EventEmitter } from 'node:events';
import pg from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { TargetSecret } from '../../../bundle/secrets.js';
import { MenuUpstreamError } from '../../../forwarder.js';
import { TargetJudgmentTimeout, type ConnectorLeg } from '../../types.js';
import { createPostgresConnector } from '../postgres.js';
import { mockPgQuery } from './postgres-query-fake.js';

const target = { kind: 'sql', dialect: 'postgres', connectionFile: '/synthetic/secret', applicationName: 'syn-lifecycle', pool: { max: 1, concurrency: 1 } } as const;
const secret = { kind: 'sql', connection: new TargetSecret('syn-private') } as const;
const leg: ConnectorLeg = { targetId: 'syn', site: null, rooms: [], call: { statement: 'SELECT 1', params: {} }, bindings: { params: {} } };
const privateError = () => new Error('syn-private-server-text');
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function fixture(stall = 'NEVER') {
  vi.useFakeTimers();
  let busy = false;
  const answer = vi.fn(async ({ text }: { text: string }) => {
    if (busy || text.startsWith(stall)) { busy = true; return new Promise<pg.QueryResult>(() => {}); }
    return { rows: text.startsWith('FETCH') ? [{ value: 1 }] : [] };
  });
  const client = Object.assign(new EventEmitter(), {
    processID: 123,
    release: vi.fn(),
    query: mockPgQuery(answer),
  });
  const cancel = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {}), query: vi.fn(async () => ({ rows: [{ cancelled: true }] })), end: vi.fn(async () => {}),
  });
  vi.spyOn(pg, 'Pool').mockImplementation(function () { return { on: vi.fn(), connect: vi.fn(async () => client) } as unknown as pg.Pool; });
  vi.spyOn(pg, 'Client').mockImplementation(function () { return cancel as unknown as pg.Client; });
  const controller = new AbortController();
  const connector = createPostgresConnector(target, secret);
  const iterator = connector.query(leg, { signal: controller.signal, deadlineMs: 10000, rowCap: 1 })[Symbol.asyncIterator]();
  return { client, cancel, controller, connector, iterator, answer };
}
it.each(['pending', 'yielded'])('C1 sanitizes checked-out client error while %s and destroys it', async (phase) => {
  const f = fixture(phase === 'pending' ? 'FETCH' : 'NEVER');
  const pull = f.iterator.next(); const result = pull.catch((error: unknown) => error);
  if (phase === 'yielded') await pull; else await flush();
  expect(() => f.client.emit('error', privateError())).not.toThrow();
  await vi.advanceTimersByTimeAsync(1100);
  const error = phase === 'yielded' ? await f.iterator.next().catch((value: unknown) => value) : await result;
  expect(error).toEqual(new MenuUpstreamError('unavailable'));
  expect(error).not.toHaveProperty('cause');
  expect(f.client.release).toHaveBeenCalledWith(expect.any(Error));
  expect(f.client.release).toHaveBeenCalledOnce();
});
it('C1 owns cancellation-client error events and destroys the data client', async () => {
  const f = fixture('FETCH');
  f.cancel.connect.mockImplementation(() => new Promise(() => {}));
  const result = f.iterator.next().catch((error: unknown) => error); await flush();
  f.controller.abort(); await flush();
  expect(() => f.cancel.emit('error', privateError())).not.toThrow();
  await vi.advanceTimersByTimeAsync(1100);
  expect(await result).toEqual(new MenuUpstreamError('timeout'));
  expect(f.cancel.end).toHaveBeenCalled();
  expect(f.client.release).toHaveBeenCalledWith(expect.any(Error));
});
it.each(['BEGIN', 'FETCH'])('C2 cancels stalled %s using processID and restores capacity within cleanup bound', async (stage) => {
  const f = fixture(stage);
  const result = f.iterator.next().catch((error: unknown) => error); await flush();
  f.controller.abort(); await flush();
  expect(f.cancel.query).toHaveBeenCalledWith({ text: 'SELECT pg_cancel_backend($1)', values: [123], queryMode: 'extended' });
  await vi.advanceTimersByTimeAsync(1100);
  expect(f.client.release).toHaveBeenCalledWith(expect.any(Error));
  expect(await result).toEqual(new MenuUpstreamError('timeout'));
  f.answer.mockResolvedValue({ rows: [] });
  const next = f.connector.query(leg, { signal: new AbortController().signal, deadlineMs: 10000, rowCap: 1 })[Symbol.asyncIterator]().next();
  await flush(); expect(await next).toEqual({ done: true, value: undefined });
});
it('C2 destroys data client if cancellation connection stalls', async () => {
  const f = fixture('FETCH'); f.cancel.connect.mockImplementation(() => new Promise(() => {}));
  const result = f.iterator.next().catch((error: unknown) => error); await flush();
  f.controller.abort(); await vi.advanceTimersByTimeAsync(1100);
  expect(f.client.release).toHaveBeenCalledWith(expect.any(Error));
  expect(await result).toEqual(new MenuUpstreamError('timeout'));
});
it('C3 return eagerly interrupts pending FETCH without an aborted signal', async () => {
  const f = fixture('FETCH');
  const result = f.iterator.next().catch((error: unknown) => error); await flush();
  const returned = f.iterator.return?.(); await flush();
  expect(f.cancel.query).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1100);
  expect(await returned).toEqual({ done: true, value: undefined });
  expect(await result).toEqual({ done: true, value: undefined });
  expect(f.controller.signal.aborted).toBe(false);
  expect(f.client.release).toHaveBeenCalledWith(expect.any(Error));
});
it.each(['BEGIN', 'FETCH'])('C4 unrelated 57014 at %s is unavailable regardless of message', async (stage) => {
  const f = fixture();
  const normal = f.answer.getMockImplementation();
  f.answer.mockImplementation(async (config) => {
    if (config.text.startsWith(stage)) throw Object.assign(privateError(), { code: '57014', message: 'canceling statement due to statement timeout' });
    return normal?.(config) ?? { rows: [] };
  });
  const error = await f.iterator.next().catch((value: unknown) => value);
  expect(error).toEqual(new MenuUpstreamError('unavailable')); expect(error).not.toHaveProperty('cause');
});
it('C4 owned judgment mechanism produces TargetJudgmentTimeout with no driver text', async () => {
  const f = fixture('FETCH'); const result = f.iterator.next().catch((error: unknown) => error); await flush();
  await vi.advanceTimersByTimeAsync(11100);
  expect(await result).toEqual(new TargetJudgmentTimeout());
});
function batchFixture(rowCap: number, stallFetchNumber = 0, emitFetch?: (query: pg.Query) => void) {
  vi.useFakeTimers();
  let busy = false;
  let fetchNumber = 0;
  let emitted = 0;
  const client = Object.assign(new EventEmitter(), {
    processID: 123,
    release: vi.fn(),
    query: mockPgQuery(async ({ text }) => {
      if (busy) return new Promise<pg.QueryResult>(() => {});
      if (text.startsWith('FETCH')) {
        fetchNumber += 1;
        if (fetchNumber === stallFetchNumber) { busy = true; return new Promise<pg.QueryResult>(() => {}); }
        const asked = Number(/^FETCH FORWARD (\d+) FROM ap_rows$/.exec(text)?.[1] ?? 1);
        return { rows: Array.from({ length: asked }, () => ({ value: ++emitted })) };
      }
      return { rows: [] };
    }, emitFetch),
  });
  const cancel = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {}), query: vi.fn(async () => ({ rows: [{ cancelled: true }] })), end: vi.fn(async () => {}),
  });
  const pool = { on: vi.fn(), connect: vi.fn(async () => client) };
  vi.spyOn(pg, 'Pool').mockImplementation(function () { return pool as unknown as pg.Pool; });
  vi.spyOn(pg, 'Client').mockImplementation(function () { return cancel as unknown as pg.Client; });
  const controller = new AbortController();
  const connector = createPostgresConnector(target, secret);
  const iterator = connector.query(leg, { signal: controller.signal, deadlineMs: 10000, rowCap })[Symbol.asyncIterator]();
  return { client, cancel, controller, connector, iterator, pool };
}
it.each(['abort', 'deadline', 'return'] as const)('cancels pending second batch on %s, releases once and restores capacity', async (cause) => {
  const f = batchFixture(600, 2);
  for (let i = 0; i < 500; i++) expect(await f.iterator.next()).toEqual({ done: false, value: { value: i + 1 } });
  const pending = f.iterator.next().catch((error: unknown) => error);
  await flush();
  let returned: Promise<IteratorResult<unknown>> | undefined;
  if (cause === 'abort') { f.controller.abort(); await flush(); }
  else if (cause === 'deadline') { await vi.advanceTimersByTimeAsync(10000); }
  else { returned = f.iterator.return?.(); await flush(); }
  expect(f.cancel.query).toHaveBeenCalledWith({ text: 'SELECT pg_cancel_backend($1)', values: [123], queryMode: 'extended' });
  expect(f.cancel.query).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1100);
  expect(f.client.release).toHaveBeenCalledOnce();
  if (cause === 'abort') expect(await pending).toEqual(new MenuUpstreamError('timeout'));
  else if (cause === 'deadline') expect(await pending).toEqual(new TargetJudgmentTimeout());
  else {
    expect(await returned).toEqual({ done: true, value: undefined });
    expect(await pending).toEqual({ done: true, value: undefined });
    expect(f.controller.signal.aborted).toBe(false);
  }
  const freshClient = Object.assign(new EventEmitter(), { processID: 124, release: vi.fn(), query: mockPgQuery(async () => ({ rows: [] })) });
  f.pool.connect.mockResolvedValueOnce(freshClient);
  const next = f.connector.query(leg, { signal: new AbortController().signal, deadlineMs: 10000, rowCap: 1 })[Symbol.asyncIterator]().next();
  await flush();
  expect(await next).toEqual({ done: true, value: undefined });
});
it.each(['abort', 'deadline', 'client-error', 'return'] as const)('stops mid-batch on %s with no further row, cancels and releases once', async (cause) => {
  const f = batchFixture(10, 0);
  expect(await f.iterator.next()).toEqual({ done: false, value: { value: 1 } });
  if (cause === 'abort') { f.controller.abort(); await flush(); }
  else if (cause === 'deadline') { await vi.advanceTimersByTimeAsync(10000); }
  else if (cause === 'client-error') { expect(() => f.client.emit('error', privateError())).not.toThrow(); await flush(); }
  else { expect(await f.iterator.return?.()).toEqual({ done: true, value: undefined }); }
  await vi.advanceTimersByTimeAsync(1100);
  if (cause === 'abort') await expect(f.iterator.next()).rejects.toEqual(new MenuUpstreamError('timeout'));
  else if (cause === 'deadline') await expect(f.iterator.next()).rejects.toEqual(new TargetJudgmentTimeout());
  else if (cause === 'client-error') await expect(f.iterator.next()).rejects.toEqual(new MenuUpstreamError('unavailable'));
  else expect(await f.iterator.next()).toEqual({ done: true, value: undefined });
  if (cause !== 'client-error') {
    expect(f.cancel.query).toHaveBeenCalledWith({ text: 'SELECT pg_cancel_backend($1)', values: [123], queryMode: 'extended' });
    expect(f.cancel.query).toHaveBeenCalledOnce();
  }
  expect(f.client.release).toHaveBeenCalledOnce();
  const freshClient = Object.assign(new EventEmitter(), { processID: 124, release: vi.fn(), query: mockPgQuery(async () => ({ rows: [] })) });
  f.pool.connect.mockResolvedValueOnce(freshClient);
  const next = f.connector.query(leg, { signal: new AbortController().signal, deadlineMs: 10000, rowCap: 1 })[Symbol.asyncIterator]().next();
  await flush();
  expect(await next).toEqual({ done: true, value: undefined });
});

it.each([
  ['abort', new MenuUpstreamError('timeout')],
  ['deadline', new TargetJudgmentTimeout()],
  ['client-error', new MenuUpstreamError('unavailable')],
  ['return', { done: true, value: undefined }],
] as const)('a queued pull observes same-turn %s before publishing', async (cause, expected) => {
  const f = batchFixture(3);
  expect(await f.iterator.next()).toEqual({ done: false, value: { value: 1 } });
  const pending = f.iterator.next().catch((error: unknown) => error);
  let returned: Promise<IteratorResult<unknown>> | undefined;
  if (cause === 'abort') f.controller.abort();
  else if (cause === 'deadline') vi.advanceTimersByTime(10000);
  else if (cause === 'client-error') f.client.emit('error', privateError());
  else returned = f.iterator.return?.();

  expect(await pending).toEqual(expected);
  if (returned) expect(await returned).toEqual(expected);
  expect(f.client.release).toHaveBeenCalledOnce();
});

it.each([
  ['queued row', 3, false],
  ['pending queued row', 3, true],
  ['end of batch', 1, false],
] as const)('times out before publishing %s when only the wall clock has advanced', async (_phase, rowCap, pending) => {
  const f = batchFixture(rowCap);
  const started = Date.now();
  expect(await f.iterator.next()).toEqual({ done: false, value: { value: 1 } });
  const pull = pending ? f.iterator.next().catch((error: unknown) => error) : undefined;
  vi.setSystemTime(started + 10001);
  expect(f.cancel.query).not.toHaveBeenCalled();

  expect(await (pull ?? f.iterator.next().catch((error: unknown) => error))).toEqual(new TargetJudgmentTimeout());
  expect(await f.iterator.next()).toEqual({ done: true, value: undefined });
  expect(f.client.query.mock.calls.map(([config]) => config)).toContainEqual({ text: 'ROLLBACK', queryMode: 'extended' });
  expect(f.cancel.query).toHaveBeenCalledOnce();
  expect(f.client.release).toHaveBeenCalledOnce();
});

it('publishes a row before FETCH ends and ignores late events after abort', async () => {
  let submitted: (query: pg.Query) => void = () => {};
  const fetch = new Promise<pg.Query>((resolve) => { submitted = resolve; });
  const f = batchFixture(3, 0, submitted);
  const first = f.iterator.next();
  const query = await fetch;
  query.emit('row', { value: 1 });
  query.emit('row', { value: 2 });
  expect(await first).toEqual({ done: false, value: { value: 1 } });

  f.controller.abort();
  expect(() => {
    query.emit('row', { value: 3 });
    query.emit('end');
    query.emit('error', privateError());
  }).not.toThrow();
  await expect(f.iterator.next()).rejects.toEqual(new MenuUpstreamError('timeout'));
  expect(await f.iterator.next()).toEqual({ done: true, value: undefined });
  expect(f.cancel.query).toHaveBeenCalledOnce();
  expect(f.client.release).toHaveBeenCalledOnce();
});
