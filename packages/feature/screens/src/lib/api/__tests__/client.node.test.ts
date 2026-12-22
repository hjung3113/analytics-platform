import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, apiHref, apiRequest, captureApiSession, configureApiClient } from '../client';
import type { SessionCheck } from '../session-check';
import { ApiError } from '../types';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

type MockFetchArgs = {
  ok?: boolean;
  status?: number;
  headers?: Record<string, string>;
  jsonBody?: unknown;
};

function mockFetch(response: MockFetchArgs): typeof fetch {
  const headers = new Headers(response.headers);
  return vi.fn(
    async () =>
      ({
        ok: response.ok ?? true,
        status: response.status ?? 200,
        headers,
        text: async () =>
          response.jsonBody !== undefined ? JSON.stringify(response.jsonBody) : '',
      }) as Response,
  ) as unknown as typeof fetch;
}

function getCallInit(fetchMock: typeof fetch): RequestInit {
  const calls = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls as [
    string,
    RequestInit,
  ][];
  const first = calls[0];
  if (!first) throw new Error('fetch was not called');
  return first[1];
}

describe('apiClient', () => {
  it('POST attaches auto-minted Idempotency-Key UUID', async () => {
    const fetchMock = mockFetch({ status: 201, jsonBody: { ok: true } });
    global.fetch = fetchMock;
    await apiClient('POST', '/x', { body: { a: 1 } });
    const headers = getCallInit(fetchMock).headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeTruthy();
    expect((headers['Idempotency-Key'] as string).length).toBeGreaterThanOrEqual(10);
  });

  it('GET omits Idempotency-Key', async () => {
    const fetchMock = mockFetch({ status: 200, jsonBody: { ok: true } });
    global.fetch = fetchMock;
    await apiClient('GET', '/x');
    const headers = getCallInit(fetchMock).headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('PATCH attaches If-Match when provided', async () => {
    const fetchMock = mockFetch({ status: 200, jsonBody: { ok: true } });
    global.fetch = fetchMock;
    await apiClient('PATCH', '/x', { ifMatch: 'W/"abc"', body: {} });
    const headers = getCallInit(fetchMock).headers as Record<string, string>;
    expect(headers['If-Match']).toBe('W/"abc"');
  });

  it('non-2xx throws ApiError with envelope.code', async () => {
    global.fetch = mockFetch({
      ok: false,
      status: 422,
      jsonBody: { code: 'validation.failed', message: 'bad' },
    });
    await expect(apiClient('POST', '/x', { body: {} })).rejects.toBeInstanceOf(ApiError);

    // Second call with fresh mock
    global.fetch = mockFetch({
      ok: false,
      status: 422,
      jsonBody: { code: 'validation.failed', message: 'bad' },
    });
    try {
      await apiClient('POST', '/x', { body: {} });
    } catch (e) {
      expect((e as ApiError).code).toBe('validation.failed');
      expect((e as ApiError).status).toBe(422);
    }
  });

  it('304 returns etag without throwing', async () => {
    const fetchMock = mockFetch({ ok: true, status: 304, headers: { etag: 'W/"abc"' } });
    global.fetch = fetchMock;
    const res = await apiClient('GET', '/x', { ifNoneMatch: 'W/"abc"' });
    expect(res.status).toBe(304);
    expect(res.etag).toBe('W/"abc"');
  });

  it('PUT does not auto-attach Idempotency-Key', async () => {
    const fetchMock = mockFetch({ status: 200, jsonBody: { ok: true } });
    global.fetch = fetchMock;
    await apiClient('PUT', '/x', { body: { a: 1 } });
    const headers = getCallInit(fetchMock).headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('uses credentials include', async () => {
    const fetchMock = mockFetch({ status: 200, jsonBody: {} });
    global.fetch = fetchMock;
    await apiClient('GET', '/x');
    const init = getCallInit(fetchMock);
    expect(init.credentials).toBe('include');
  });

  it('429 ApiError populates rateLimit + retryAfterSeconds from headers', async () => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 30;
    global.fetch = mockFetch({
      ok: false,
      status: 429,
      headers: {
        'x-ratelimit-limit': '100',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(resetEpoch),
        'retry-after': '30',
      },
      jsonBody: {
        code: 'rate_limited.actor',
        message: 'rate limit exceeded',
        detail: { retry_after_seconds: 30 },
      },
    });
    try {
      await apiClient('POST', '/x', { body: {} });
      throw new Error('should have thrown');
    } catch (e) {
      const err = e as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.code).toBe('rate_limited.actor');
      expect(err.retryAfterSeconds).toBe(30);
      expect(err.rateLimit).toEqual({
        limit: 100,
        remaining: 0,
        resetAt: new Date(resetEpoch * 1000),
      });
    }
  });

  it('200 ApiResponse exposes rateLimit when headers present', async () => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 60;
    global.fetch = mockFetch({
      status: 200,
      jsonBody: { ok: true },
      headers: {
        'x-ratelimit-limit': '50',
        'x-ratelimit-remaining': '49',
        'x-ratelimit-reset': String(resetEpoch),
      },
    });
    const res = await apiClient('GET', '/x');
    expect(res.rateLimit).toEqual({
      limit: 50,
      remaining: 49,
      resetAt: new Date(resetEpoch * 1000),
    });
    expect(res.retryAfterSeconds).toBeUndefined();
  });

  it('omits rateLimit when any ratelimit header missing', async () => {
    global.fetch = mockFetch({
      status: 200,
      jsonBody: {},
      headers: { 'x-ratelimit-limit': '50' },
    });
    const res = await apiClient('GET', '/x');
    expect(res.rateLimit).toBeUndefined();
  });
});

describe('configureApiClient', () => {
  const parseAny = (data: unknown): unknown => data;

  it.each([
    ['replacement session', 0, 0],
    ['aborted request', 0, 0],
    ['current session', 1, 0],
    ['legacy configuration replaced during the request', 1, 0],
    ['unconfigured client', 0, 0],
  ] as const)('handles a 401 after reading its body for %s', async (scenario, firstCalls, replacementCalls) => {
    const error = { code: 'auth.session_invalid', message: 'Synthetic session expired' };
    let finishBody!: (text: string) => void;
    const body = new Promise<string>(resolve => { finishBody = resolve; });
    const response = Response.json(error, { status: 401 });
    const readBody = vi.spyOn(response, 'text').mockReturnValue(body);
    global.fetch = vi.fn(async () => response);

    const first = vi.fn();
    const replacement = vi.fn();
    let current = true;
    if (scenario === 'legacy configuration replaced during the request') {
      configureApiClient({ basePath: '/api/features', onUnauthorized: first });
    } else if (scenario !== 'unconfigured client') {
      configureApiClient({ basePath: '/api/features', onUnauthorized: first, isSessionCurrent: () => current });
    }
    const controller = new AbortController();
    const request = apiClient('GET', '/notifications', { signal: controller.signal });
    await Promise.resolve();
    expect(readBody).toHaveBeenCalledOnce();

    if (scenario === 'replacement session') {
      current = false;
      configureApiClient({ basePath: '/api/features', onUnauthorized: replacement, isSessionCurrent: () => true });
    } else if (scenario === 'aborted request') {
      controller.abort();
    } else if (scenario === 'legacy configuration replaced during the request') {
      configureApiClient({ basePath: '/api/features', onUnauthorized: replacement });
    }

    finishBody(JSON.stringify(error));
    await expect(request).rejects.toMatchObject({ name: 'ApiError', status: 401, code: error.code, message: error.message });
    expect(first).toHaveBeenCalledTimes(firstCalls);
    expect(replacement).toHaveBeenCalledTimes(replacementCalls);
  });

  it('prefixes every request path with the base path', async () => {
    const fetchMock = mockFetch({ status: 200, jsonBody: { ok: true } });
    global.fetch = fetchMock;
    configureApiClient({ basePath: '/api/features' });
    await apiRequest('GET', '/notifications?unread=true', parseAny);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/features/notifications?unread=true',
      expect.anything(),
    );
  });

  it('calls onUnauthorized once on a 401 and still rejects with the ApiError', async () => {
    global.fetch = mockFetch({
      ok: false,
      status: 401,
      jsonBody: { code: 'auth.session_invalid', message: 'no session' },
    });
    const onUnauthorized = vi.fn();
    configureApiClient({ basePath: '/api/features', onUnauthorized });
    await expect(apiRequest('GET', '/notifications', parseAny)).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not call onUnauthorized on a 403', async () => {
    global.fetch = mockFetch({
      ok: false,
      status: 403,
      jsonBody: { code: 'permission.denied', message: 'denied' },
    });
    const onUnauthorized = vi.fn();
    configureApiClient({ basePath: '/api/features', onUnauthorized });
    await expect(apiRequest('GET', '/notifications', parseAny)).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe('a request keeps the transport it started under', () => {
  /** A request held at its response, so the test can move the session on before it arrives. */
  function held(signal?: AbortSignal, method = 'GET') {
    let answer!: (response: Response) => void;
    let fail!: (error: unknown) => void;
    global.fetch = vi.fn(() => new Promise<Response>((resolve, reject) => { answer = resolve; fail = reject; }));
    const request = apiClient(method, '/notifications', signal ? { signal } : {});
    const settled = vi.fn();
    void request.then(() => settled('resolved'), () => settled('rejected'));
    return { request, settled, answer, fail };
  }
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it('leaves the first configuration its own base path and currency check when a second one is configured', async () => {
    let firstCurrent = true;
    configureApiClient({ basePath: '/api/first', isSessionCurrent: () => firstCurrent });
    const firstSession = captureApiSession();
    const { answer, request } = held();
    configureApiClient({ basePath: '/api/second', isSessionCurrent: () => true });
    firstCurrent = false;

    expect(global.fetch).toHaveBeenCalledWith('/api/first/notifications', expect.anything());
    expect(firstSession()).toBe(false);
    expect(captureApiSession()()).toBe(true);
    expect(apiHref('/files')).toBe('/api/second/files');
    answer(Response.json({}));
    await expect(request).resolves.toMatchObject({ status: 200 });
  });

  it.each(['success', 'server error', 'unauthorized', 'network failure'] as const)(
    'never hands a late read %s to a caller whose session generation was replaced', async outcome => {
      let superseded = false;
      const first = vi.fn();
      const second = vi.fn();
      configureApiClient({ basePath: '/api/first', onUnauthorized: first, isSuperseded: () => superseded });
      const { answer, fail, settled } = held();
      superseded = true;
      configureApiClient({ basePath: '/api/second', onUnauthorized: second });

      if (outcome === 'network failure') fail(new TypeError('synthetic network failure'));
      else answer(Response.json({}, { status: { success: 200, 'server error': 500, unauthorized: 401 }[outcome] }));
      await flush();

      expect(settled).not.toHaveBeenCalled();
      expect(first).not.toHaveBeenCalled();
      expect(second).not.toHaveBeenCalled();
    });

  it('never hands over a read body that finishes after the generation was replaced', async () => {
    let superseded = false;
    configureApiClient({ basePath: '/api/first', isSuperseded: () => superseded });
    let finishBody!: (text: string) => void;
    const response = Response.json({});
    vi.spyOn(response, 'text').mockReturnValue(new Promise<string>(resolve => { finishBody = resolve; }));
    const { answer, settled } = held();
    answer(response);
    await flush();
    superseded = true;
    finishBody('{}');
    await flush();
    expect(settled).not.toHaveBeenCalled();
  });

  // A write may already be committed: the caller's compensation, refetch and rollback hang on its result.
  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('settles a %s that succeeds after its generation was replaced', async method => {
    let superseded = false;
    configureApiClient({ basePath: '/api/first', isSuperseded: () => superseded });
    const { answer, request } = held(undefined, method);
    superseded = true;
    configureApiClient({ basePath: '/api/second' });
    answer(Response.json({ id: 'synthetic' }));
    await expect(request).resolves.toMatchObject({ status: 200, data: { id: 'synthetic' } });
  });

  it.each([
    ['server error', { status: 500 }],
    ['unauthorized', { status: 401 }],
    ['network failure', { message: 'synthetic network failure' }],
  ] as const)('rejects a replaced generation\'s late write %s without reaching either 401 handler', async (outcome, expected) => {
    let superseded = false;
    const first = vi.fn();
    const second = vi.fn();
    configureApiClient({ basePath: '/api/first', onUnauthorized: first, isSessionCurrent: () => !superseded, isSuperseded: () => superseded });
    const { answer, fail, request } = held(undefined, 'PATCH');
    superseded = true;
    configureApiClient({ basePath: '/api/second', onUnauthorized: second });

    if (outcome === 'network failure') fail(new TypeError('synthetic network failure'));
    else answer(Response.json({}, expected as ResponseInit));

    await expect(request).rejects.toMatchObject(expected);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it('hands over a write body that finishes after the generation was replaced', async () => {
    let superseded = false;
    configureApiClient({ basePath: '/api/first', isSuperseded: () => superseded });
    let finishBody!: (text: string) => void;
    const response = Response.json({});
    vi.spyOn(response, 'text').mockReturnValue(new Promise<string>(resolve => { finishBody = resolve; }));
    const { answer, request } = held(undefined, 'POST');
    answer(response);
    await flush();
    superseded = true;
    finishBody('{}');
    await expect(request).resolves.toMatchObject({ status: 200 });
  });

  it('still rejects a request its caller aborted, replaced generation or not', async () => {
    const controller = new AbortController();
    configureApiClient({ basePath: '/api/first', isSuperseded: () => true });
    const { fail, request } = held(controller.signal);
    controller.abort();
    fail(controller.signal.reason);
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('while the host re-checks the session (#4342)', () => {
  type State = SessionCheck['state'];

  /** A host session the test moves by hand, over a server whose answers it releases one by one. */
  function host(superseded = () => false) {
    let state: State = 'confirmed';
    let revision = 0;
    let started = 0;
    let settle = () => {};
    let settled = Promise.resolve();
    const answers: ((response: Response) => void)[] = [];
    global.fetch = vi.fn(() => new Promise<Response>(resolve => { answers.push(resolve); }));
    const onUnauthorized = vi.fn(() => { startCheck(); });
    function startCheck() {
      if (state === 'checking') return;
      state = 'checking';
      started += 1;
      settled = new Promise(resolve => { settle = resolve; });
    }
    configureApiClient({ basePath: '/api/features', onUnauthorized, isSuperseded: superseded, sessionCheck: () => ({ state, revision, started, settled }) });
    return {
      startCheck, onUnauthorized,
      async finish(next: Exclude<State, 'checking'>, account: 'same' | 'other' = 'same') {
        if (account === 'other') revision += 1;
        state = next;
        settle();
        await flush();
      },
      async answer(body: unknown, status = 200) {
        const next = answers.shift();
        if (!next) throw new Error('No request is waiting for an answer');
        next(Response.json(body, { status }));
        await flush();
      },
      sent: () => vi.mocked(global.fetch).mock.calls.length,
    };
  }
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const start = (method: string, signal?: AbortSignal) => {
    const settled = vi.fn();
    apiClient<{ from: string }>(method, '/items', signal ? { signal } : {}).then(({ data }) => settled(data), error => settled(error));
    return settled;
  };
  const RETRYABLE = { name: 'ApiError', status: 503, code: 'internal.unexpected' };

  it.each(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'])('a %s started during the check is sent only once the session is confirmed', async method => {
    const session = host();
    session.startCheck();
    const settled = start(method);
    await flush();
    expect(session.sent()).toBe(0);
    await session.finish('confirmed');
    expect(session.sent()).toBe(1);
    await session.answer({ from: 'confirmed' });
    expect(settled).toHaveBeenCalledExactlyOnceWith({ from: 'confirmed' });
  });

  it.each(['GET', 'POST'])('a %s started during a check that fails, or after it, rejects as retryable and is never sent', async method => {
    const session = host();
    session.startCheck();
    const during = start(method);
    await session.finish('failed');
    const after = start(method);
    await flush();
    for (const settled of [during, after]) expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(RETRYABLE));
    expect(session.sent()).toBe(0);
    await session.finish('confirmed');
    start(method);
    expect(session.sent()).toBe(1);
  });

  it.each([
    ['another account', 'confirmed', 'other'],
    ['a lost session', 'lost', 'same'],
  ] as const)('after %s, reads never settle, a held write is refused unsent, and a sent write settles', async (_name, state, account) => {
    const session = host();
    const sentRead = start('GET');
    const sentWrite = start('POST');
    session.startCheck();
    const heldRead = start('GET');
    const heldWrite = start('POST');
    await session.answer({ from: 'unknown' });
    await session.finish(state, account);
    await session.answer({ from: 'write' });
    expect(session.sent()).toBe(2);
    expect(sentRead).not.toHaveBeenCalled();
    expect(heldRead).not.toHaveBeenCalled();
    expect(heldWrite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 401, code: 'auth.session_invalid' }));
    expect(sentWrite).toHaveBeenCalledExactlyOnceWith({ from: 'write' });
    expect(session.onUnauthorized).not.toHaveBeenCalled();
  });

  it.each([[200], [401], [500]])('a read answered %s during the check is never handed over: it is read again once the session is confirmed', async status => {
    const session = host();
    const settled = start('GET');
    session.startCheck();
    await session.answer({ from: 'unknown' }, status);
    expect(settled).not.toHaveBeenCalled();
    await session.finish('confirmed');
    expect(session.sent()).toBe(2);
    await session.answer({ from: 'confirmed' });
    expect(settled).toHaveBeenCalledExactlyOnceWith({ from: 'confirmed' });
    expect(session.onUnauthorized).not.toHaveBeenCalled();
  });

  it('a read answered only after the whole check is read again too', async () => {
    const session = host();
    const settled = start('GET');
    session.startCheck();
    await session.finish('confirmed');
    await session.answer({ from: 'unknown' });
    expect(settled).not.toHaveBeenCalled();
    await session.answer({ from: 'confirmed' });
    expect(settled).toHaveBeenCalledExactlyOnceWith({ from: 'confirmed' });
  });

  it('a read answered during a check that fails rejects as retryable', async () => {
    const session = host();
    const settled = start('GET');
    session.startCheck();
    await session.answer({ from: 'unknown' });
    await session.finish('failed');
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(RETRYABLE));
    expect(session.sent()).toBe(1);
  });

  it('gives up as retryable when a second check overlaps the repeated read', async () => {
    const session = host();
    const settled = start('GET');
    for (let check = 0; check < 2; check += 1) {
      session.startCheck();
      await session.answer({ from: 'unknown' });
      await session.finish('confirmed');
    }
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(RETRYABLE));
    expect(session.sent()).toBe(2);
  });

  it.each([200, 401])('a write already sent settles with its own %s during the check and is not sent again', async status => {
    const session = host();
    const settled = start('POST');
    session.startCheck();
    await session.answer({ from: 'write' }, status);
    expect(settled).toHaveBeenCalledExactlyOnceWith(status === 200 ? { from: 'write' } : expect.objectContaining({ status: 401 }));
    await session.finish('confirmed');
    expect(session.sent()).toBe(1);
  });

  it('the read whose 401 starts the check rejects at once with it', async () => {
    const session = host();
    const settled = start('GET');
    await session.answer({ code: 'auth.session_invalid', message: 'x' }, 401);
    expect(session.onUnauthorized).toHaveBeenCalledOnce();
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 401 }));
  });

  it.each([
    ['held before sending', 'GET', false, false],
    ['held write', 'POST', false, false],
    ['answered during the check', 'GET', true, false],
    ['dropped after the session was lost', 'GET', true, true],
  ] as const)('an abort rejects a request that is %s with its reason', async (_name, method, sentFirst, lost) => {
    const session = host();
    const controller = new AbortController();
    const reason = new Error('synthetic abort');
    let settled!: ReturnType<typeof start>;
    if (sentFirst) settled = start(method, controller.signal);
    session.startCheck();
    if (sentFirst) await session.answer({ from: 'unknown' });
    else settled = start(method, controller.signal);
    if (lost) await session.finish('lost');
    await flush();
    expect(settled).not.toHaveBeenCalled();
    controller.abort(reason);
    await flush();
    expect(settled).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('sends nothing for a generation that is already superseded', async () => {
    const session = host(() => true);
    const read = start('GET');
    const write = start('POST');
    await flush();
    expect(session.sent()).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 401 }));
  });
});
