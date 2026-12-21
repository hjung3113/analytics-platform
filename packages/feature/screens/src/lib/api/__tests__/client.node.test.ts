import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, apiRequest, configureApiClient } from '../client';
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
    ['legacy configuration replaced during the request', 0, 1],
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
