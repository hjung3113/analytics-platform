import { describe, expect, it, vi } from 'vitest';
import { bootstrapHttpAdapter, bootstrapRequest } from '../../index.js';
import { bootstrapBody, hang, json, opaqueRedirect, server, type Handler } from '../../__tests__/test-support.js';

const run = (handler: Handler, options = {}) => {
  const s = server(handler);
  return { s, result: bootstrapHttpAdapter({ fetch: s.fetch, ...options }) };
};

describe('bootstrapHttpAdapter', () => {
  it('200 with a good body is ready, and sends a same-origin, manual-redirect, CSRF-free GET with a correlation id', async () => {
    const { s, result } = run(() => json(bootstrapBody()));
    const r = await result;
    expect(r.kind).toBe('ready');
    const call = s.calls[0]!;
    expect(call.method).toBe('GET');
    expect(call.url).toBe('/api/v1/platform/bootstrap');
    expect(call.init.credentials).toBe('same-origin');
    expect(call.init.redirect).toBe('manual');
    expect(call.headers['X-Correlation-Id']).toMatch(/^req-[0-9a-f]{16}-[0-9a-f]{12}$/);
    expect(call.headers['X-CSRF-Token']).toBeUndefined();
  });

  it('ready also exposes the saved-view store and importLocal on the same session', async () => {
    const r = await run(() => json(bootstrapBody())).result;
    if (r.kind !== 'ready') throw new Error('not ready');
    expect(typeof r.store.list).toBe('function');
    expect(typeof r.importLocal).toBe('function');
    expect(r.store).not.toHaveProperty('importLocal');
  });

  it('prefixes every request with options.base', async () => {
    const { s, result } = run(() => json(bootstrapBody()));
    await bootstrapHttpAdapter({ fetch: s.fetch, base: 'https://api.example' });
    await result;
    expect(s.calls.map((c) => c.url)).toEqual(['/api/v1/platform/bootstrap', 'https://api.example/api/v1/platform/bootstrap']);
  });

  it.each<[string, Handler]>([
    ['401', () => new Response('', { status: 401 })],
    ['302', () => new Response(null, { status: 302, headers: { Location: 'https://idp.example/login' } })],
    ['opaqueredirect', () => opaqueRedirect()],
  ])('%s is login', async (_name, handler) => {
    const { result } = run(handler);
    expect(await result).toEqual({ kind: 'login' });
  });

  it.each<[string, Handler]>([
    ['500', () => new Response('boom', { status: 500, headers: { 'X-Correlation-Id': 'srv-9' } })],
    ['503', () => new Response('', { status: 503, headers: { 'X-Correlation-Id': 'srv-9' } })],
    ['403', () => new Response('', { status: 403, headers: { 'X-Correlation-Id': 'srv-9' } })],
    ['200 that is not JSON', () => new Response('<html>', { status: 200, headers: { 'X-Correlation-Id': 'srv-9' } })],
    ['200 without csrfToken', () => json({ ...bootstrapBody(), csrfToken: undefined }, { headers: { 'X-Correlation-Id': 'srv-9' } })],
    ['200 without a session', () => json({ ...bootstrapBody(), session: null }, { headers: { 'X-Correlation-Id': 'srv-9' } })],
  ])('%s is unavailable with the response correlation id', async (_name, handler) => {
    const { result } = run(handler);
    expect(await result).toEqual({ kind: 'unavailable', correlationId: 'srv-9' });
  });

  it('429 with a Retry-After in seconds is throttled with the id and the wait (#1179)', async () => {
    const { result } = run(() => new Response('', { status: 429, headers: { 'X-Correlation-Id': 'srv-9', 'Retry-After': '30' } }));
    expect(await result).toEqual({ kind: 'throttled', correlationId: 'srv-9', retryAfterSeconds: 30 });
  });

  it.each<[string, Record<string, string>]>([
    ['without Retry-After', {}],
    ['with an unparseable Retry-After', { 'Retry-After': 'soon' }],
  ])('429 %s is throttled with the id and no seconds', async (_name, headers) => {
    const { result } = run(() => new Response('', { status: 429, headers: { 'X-Correlation-Id': 'srv-9', ...headers } }));
    expect(await result).toEqual({ kind: 'throttled', correlationId: 'srv-9' });
  });

  it('a network failure is unavailable with the request correlation id', async () => {
    const { s, result } = run(() => {
      throw new TypeError('Failed to fetch');
    });
    const r = await result;
    expect(r).toEqual({ kind: 'unavailable', correlationId: s.calls[0]!.headers['X-Correlation-Id'] });
  });

  it('a timeout is unavailable', async () => {
    const { result } = run(hang, { timeoutMs: 5 });
    const r = await result;
    expect(r.kind).toBe('unavailable');
  });

  it('never rejects, even when fetch throws before returning a promise', async () => {
    const r = await bootstrapHttpAdapter({
      fetch: (() => {
        throw new Error('sync');
      }) as unknown as typeof fetch,
    });
    expect(r.kind).toBe('unavailable');
    expect(r.kind === 'unavailable' && r.correlationId).toMatch(/^req-/);
  });

  it('ignores an unsafe response correlation id', async () => {
    const { s, result } = run(() => new Response('', { status: 500, headers: { 'X-Correlation-Id': 'a b\tc' } }));
    const r = await result;
    expect(r).toEqual({ kind: 'unavailable', correlationId: s.calls[0]!.headers['X-Correlation-Id'] });
  });
});

describe('the first session read, sent by someone else (#4550)', () => {
  it.each(['', 'https://api.example'])('bootstrapRequest(%j) is the request the adapter itself sends', async (base) => {
    const { s, result } = run(() => json(bootstrapBody()), { base });
    await result;
    const { signal, body, ...sent } = s.calls[0]!.init;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(body).toBeUndefined();
    const early = bootstrapRequest(base);
    expect(early.url).toBe(s.calls[0]!.url);
    expect(early.correlationId).toMatch(/^req-[0-9a-f]{16}-[0-9a-f]{12}$/);
    expect(early.init).toEqual({ ...sent, headers: { ...s.calls[0]!.headers, 'X-Correlation-Id': early.correlationId } });
  });

  it('bootstrapRequest().timeoutMs is how long the adapter itself waits by default', async () => {
    vi.useFakeTimers();
    try {
      const { s, result } = run(hang);
      const { signal } = s.calls[0]!.init;
      await vi.advanceTimersByTimeAsync(bootstrapRequest().timeoutMs - 1);
      expect(signal!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal!.aborted).toBe(true);
      expect((await result).kind).toBe('unavailable');
    } finally {
      vi.useRealTimers();
    }
  });

  it('bootstrapCorrelationId names the first read only; a re-check uses a fresh id', async () => {
    const { s, result } = run((call) => (call.path.endsWith('/bootstrap') ? json(bootstrapBody()) : new Response('', { status: 401 })), { bootstrapCorrelationId: 'req-early' });
    const r = await result;
    if (r.kind !== 'ready') throw new Error('not ready');
    await r.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never);
    await vi.waitFor(() => expect(s.count('/platform/bootstrap')).toBe(2));
    const ids = s.calls.map((call) => call.headers['X-Correlation-Id']);
    expect(ids[0]).toBe('req-early');
    expect(ids.slice(1)).not.toContain('req-early');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a timeout reports bootstrapCorrelationId', async () => {
    const { result } = run(hang, { timeoutMs: 5, bootstrapCorrelationId: 'req-early' });
    expect(await result).toEqual({ kind: 'unavailable', correlationId: 'req-early' });
  });
});

describe('confirmSessionLoss asks the server first (#4342)', () => {
  const reported = async (boot: () => Response | Promise<Response>) => {
    let started = false;
    const onSessionLost = vi.fn();
    const { s, result } = run((call) => {
      if (!call.path.endsWith('/bootstrap')) return new Response('', { status: 401 });
      if (started) return boot();
      started = true;
      return json(bootstrapBody());
    }, { onSessionLost });
    const r = await result;
    if (r.kind !== 'ready') throw new Error('not ready');
    return { s, r, onSessionLost };
  };

  it('reports arriving together with an adapter 401 share one check and one loss', async () => {
    let answerCheck!: (response: Response) => void;
    const { s, r, onSessionLost } = await reported(() => new Promise<Response>(resolve => { answerCheck = resolve; }));
    r.confirmSessionLoss!();
    r.confirmSessionLoss!();
    expect(s.count('/platform/bootstrap')).toBe(2); // the first read and the one check the reports opened
    await r.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never);
    expect(s.count('/platform/bootstrap')).toBe(2);
    expect(onSessionLost).not.toHaveBeenCalled();
    answerCheck(new Response('', { status: 401 }));
    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledExactlyOnceWith());
    r.confirmSessionLoss!();
    expect(s.count('/platform/bootstrap')).toBe(2);
  });

  it('another signed-in user ends the session with the reason and publishes nothing', async () => {
    const other = bootstrapBody('v2', 't2');
    other.session.user.id = 'u2';
    const { r, onSessionLost } = await reported(() => json(other));
    const onChange = vi.fn();
    const stop = r.adapter.subscribe(onChange);
    r.confirmSessionLoss!();
    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledExactlyOnceWith({ reason: 'account-changed' }));
    expect(r.adapter.session().user.id).toBe('u1');
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    { answer: 'a login is needed', boot: () => new Response('', { status: 401 }), ends: true },
    { answer: 'another user', boot: () => { const other = bootstrapBody('v2', 't2'); other.session.user.id = 'u2'; return json(other); }, ends: true },
    { answer: 'the same user', boot: () => json(bootstrapBody('v2', 't2')), ends: false },
    { answer: 'a failure', boot: () => new Response('', { status: 503 }), ends: false },
  ])('isSessionOver changes with the confirmed end, before onSessionLost runs: $answer', async ({ boot, ends }) => {
    let answerCheck!: () => void;
    const { s, r, onSessionLost } = await reported(() => new Promise<Response>(resolve => { answerCheck = () => resolve(boot()); }));
    const atLoss: (boolean | undefined)[] = [];
    onSessionLost.mockImplementation(() => { atLoss.push(r.isSessionOver?.()); });
    r.confirmSessionLoss!();
    expect(s.count('/platform/bootstrap')).toBe(2);
    expect(r.isSessionOver?.()).toBe(false); // a check alone ends nothing
    answerCheck();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(atLoss).toEqual(ends ? [true] : []);
    expect(r.isSessionOver?.()).toBe(ends);
  });

  it.each([429, 503])('a check that failed with %s while nothing listened is made up once a listener arrives', async (status) => {
    vi.useFakeTimers();
    try {
      let answer = status;
      const { s, r, onSessionLost } = await reported(() => new Response('', { status: answer }));
      r.confirmSessionLoss!();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(vi.getTimerCount()).toBe(0); // no listener: nothing is scheduled
      answer = 401;
      const stop = r.adapter.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(3_999);
      expect(s.count('/platform/bootstrap')).toBe(2); // still inside the 5 s wait
      expect(onSessionLost).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onSessionLost).toHaveBeenCalledOnce();
      expect(s.count('/platform/bootstrap')).toBe(3);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
