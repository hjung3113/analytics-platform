// apiRequest.test.ts — #398: the runtime-parsed API seam.
// Fetch is mocked exactly like client.test.ts; every negative assertion is
// paired with a positive twin (the valid-payload test) so a broken mock or
// wiring cannot pass vacuously.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type ApiParser, apiRequest, configureApiClient } from '../client';
import { LazyApiParser } from '../lazy-parser';
import { ApiError, ApiParseError } from '../types';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

type MockFetchArgs = {
  ok?: boolean;
  status: number;
  headers?: Record<string, string>;
  jsonBody?: unknown;
  /** Raw (possibly non-JSON) body text; wins over jsonBody. */
  rawBody?: string;
};

function mockFetch(response: MockFetchArgs): typeof fetch {
  const headers = new Headers(response.headers);
  return vi.fn(
    async () =>
      ({
        ok: response.ok ?? (response.status >= 200 && response.status < 300),
        status: response.status,
        headers,
        text: async () =>
          response.rawBody !== undefined
            ? response.rawBody
            : response.jsonBody !== undefined
              ? JSON.stringify(response.jsonBody)
              : '',
      }) as Response,
  ) as unknown as typeof fetch;
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error('expected the promise to reject');
}

const thingSchema = z.object({ id: z.string(), count: z.number().int() });

describe('apiRequest', () => {
  it('parses a valid payload and preserves etag, requestId, and rateLimit', async () => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 60;
    global.fetch = mockFetch({
      status: 200,
      jsonBody: { id: 'x', count: 2 },
      headers: {
        etag: 'W/"v1"',
        'x-request-id': 'req-1',
        'x-ratelimit-limit': '50',
        'x-ratelimit-remaining': '49',
        'x-ratelimit-reset': String(resetEpoch),
      },
    });
    const res = await apiRequest('GET', '/things', thingSchema);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ id: 'x', count: 2 });
    expect(res.etag).toBe('W/"v1"');
    expect(res.requestId).toBe('req-1');
    expect(res.rateLimit).toEqual({
      limit: 50,
      remaining: 49,
      resetAt: new Date(resetEpoch * 1000),
    });
  });

  it('rejects a malformed payload with ApiParseError (an ApiError) at the response status', async () => {
    global.fetch = mockFetch({
      status: 200,
      jsonBody: { id: 'x', count: 'not-a-number' },
      headers: { 'x-request-id': 'req-2' },
    });
    const err = (await catchError(
      apiRequest('GET', '/things?scope=all', thingSchema),
    )) as ApiParseError;

    expect(err).toBeInstanceOf(ApiParseError);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.name).toBe('ApiParseError');
    expect(err.status).toBe(200);
    expect(err.code).toBe('internal.unexpected');
    expect(err.envelope.message).toBe('invalid response payload');
    expect(err.requestId).toBe('req-2');
    expect(err.detail?.endpoint).toBe('GET /things');

    const issues = err.detail?.issues as Array<{ path: string[]; code: string }>;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual({ path: ['count'], code: 'invalid_type' });

    // Privacy contract: the offending payload value never surfaces.
    const dumped = JSON.stringify({ message: err.message, detail: err.detail });
    expect(dumped).not.toContain('not-a-number');
  });

  it('bounds detail.issues to five entries', async () => {
    const wide = z.object({
      a: z.number(),
      b: z.number(),
      c: z.number(),
      d: z.number(),
      e: z.number(),
      f: z.number(),
      g: z.number(),
    });
    global.fetch = mockFetch({
      status: 200,
      jsonBody: { a: 'x', b: 'x', c: 'x', d: 'x', e: 'x', f: 'x', g: 'x' },
    });
    const err = (await catchError(apiRequest('GET', '/wide', wide))) as ApiParseError;
    expect(err.detail?.issues).toHaveLength(5);
  });

  it('error envelopes still throw plain ApiError and the parser is never invoked', async () => {
    const parser = { parse: vi.fn() };
    global.fetch = mockFetch({
      ok: false,
      status: 404,
      jsonBody: { code: 'not_found.record', message: 'nope' },
    });
    const err = (await catchError(apiRequest('GET', '/things', parser))) as ApiError;

    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(ApiParseError);
    expect(err.status).toBe(404);
    expect(err.code).toBe('not_found.record');
    expect(parser.parse).not.toHaveBeenCalled();
  });

  it.each([
    ['401 plain text', 401, 'Unauthorized', 1],
    ['502 HTML page', 502, '<html>Bad gateway</html>', 0],
  ])(
    'a non-JSON error body (%s) throws ApiError with the real status and the generic envelope',
    async (_label, status, rawBody, unauthorizedCalls) => {
      const onUnauthorized = vi.fn();
      configureApiClient({ basePath: '', onUnauthorized });
      try {
        global.fetch = mockFetch({ ok: false, status, rawBody });
        const err = (await catchError(apiRequest('GET', '/things', thingSchema))) as ApiError;

        expect(err).toBeInstanceOf(ApiError);
        expect(err.status).toBe(status);
        expect(err.code).toBe('internal.unexpected');
        expect(onUnauthorized).toHaveBeenCalledTimes(unauthorizedCalls);
      } finally {
        configureApiClient({ basePath: '' });
      }
    },
  );

  it('304 resolves without parsing and keeps the etag', async () => {
    const parser = { parse: vi.fn() };
    global.fetch = mockFetch({ status: 304, headers: { etag: 'W/"v2"' } });
    const res = await apiRequest('GET', '/things', parser, { ifNoneMatch: 'W/"v2"' });
    expect(res.status).toBe(304);
    expect(res.data).toBeUndefined();
    expect(res.etag).toBe('W/"v2"');
    expect(parser.parse).not.toHaveBeenCalled();
  });

  it('204 empty body hands undefined to a parser that accepts it', async () => {
    const parser = vi.fn((data: unknown) => (data === undefined ? 'empty-ok' : data));
    global.fetch = mockFetch({ status: 204 });
    const res = await apiRequest('GET', '/things', parser);
    expect(res.status).toBe(204);
    expect(res.data).toBe('empty-ok');
    expect(parser).toHaveBeenCalledWith(undefined);
  });

  it('wraps non-Zod parser failures in ApiParseError with an empty issue list', async () => {
    const parser = {
      parse: vi.fn(() => {
        throw new Error('boom');
      }),
    };
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    const err = (await catchError(apiRequest('GET', '/things', parser))) as ApiParseError;
    expect(err).toBeInstanceOf(ApiParseError);
    expect(err.status).toBe(200);
    expect(err.detail?.issues).toEqual([]);
  });

  it('accepts a bare function parser (structural contract)', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 3 } });
    const res = await apiRequest('GET', '/things', (data: unknown) => thingSchema.parse(data));
    expect(res.data).toEqual({ id: 'x', count: 3 });
  });

  it('wraps a non-JSON 2xx body (HTML page, truncated JSON) in ApiParseError without echoing the body', async () => {
    // Valid twin first: the same route with a JSON body parses.
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    await expect(apiRequest('GET', '/things/1', thingSchema)).resolves.toMatchObject({
      data: { id: 'x', count: 1 },
    });

    for (const rawBody of [
      '<html><body>Bad gateway SECRET-TOKEN-123</body></html>',
      '{"id": "x", "cou',
    ]) {
      global.fetch = mockFetch({
        status: 200,
        rawBody,
        headers: { 'x-request-id': 'req-9' },
      });
      const error = await catchError(apiRequest('GET', '/things/1', thingSchema));
      expect(error).toBeInstanceOf(ApiParseError);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiParseError).status).toBe(200);
      expect((error as ApiParseError).requestId).toBe('req-9');
      expect((error as ApiParseError).detail?.issues).toEqual([]);
      expect(JSON.stringify(error) + (error as Error).message).not.toContain('SECRET-TOKEN-123');
    }
  });
});

describe('apiRequest with a parser in its own file (#4924)', () => {
  type Thing = z.infer<typeof thingSchema>;
  /** A parser whose file arrives, or fails, when the test says so. */
  function heldParser() {
    let resolve!: (parser: ApiParser<Thing>) => void;
    let reject!: (error: unknown) => void;
    const file = new Promise<ApiParser<Thing>>((yes, no) => { resolve = yes; reject = no; });
    const load = vi.fn(() => file);
    return { resolve, reject, load, parser: new LazyApiParser(load) };
  }
  const settled = async (promise: Promise<unknown>) => {
    let done = false;
    void promise.then(() => { done = true; }, () => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return done;
  };

  afterEach(() => {
    configureApiClient({ basePath: '' });
  });

  it('starts the file beside the request and gives out nothing before it has parsed', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    const file = heldParser();
    const read = apiRequest('GET', '/things', file.parser);
    expect(file.load).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(await settled(read)).toBe(false);
    file.resolve(thingSchema);
    await expect(read).resolves.toMatchObject({ data: { id: 'x', count: 1 } });
  });

  it('still refuses a body that breaks the contract', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 'many' } });
    const error = await catchError(apiRequest('GET', '/things', new LazyApiParser(async () => thingSchema)));
    expect(error).toBeInstanceOf(ApiParseError);
  });

  it('fails the read when the file does not arrive, and the next read asks for it again', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    const lost = new TypeError('Failed to fetch dynamically imported module');
    const load = vi.fn<() => Promise<ApiParser<Thing>>>().mockRejectedValueOnce(lost).mockResolvedValue(thingSchema);
    expect(await catchError(apiRequest('GET', '/things', new LazyApiParser(load)))).toBe(lost);
    await expect(apiRequest('GET', '/things', new LazyApiParser(load))).resolves.toMatchObject({ data: { id: 'x', count: 1 } });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reports the request failure, not the file failure, when both fail', async () => {
    global.fetch = mockFetch({ status: 503, jsonBody: { error: { code: 'unavailable', message: 'down' } } });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const error = await catchError(apiRequest('GET', '/things', new LazyApiParser<Thing>(() => Promise.reject(new TypeError('lost')))));
      expect(error).toBeInstanceOf(ApiError);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it.each(['arrives', 'is lost'])('never settles a read whose session was replaced before the file %s', async (end) => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    let superseded = false;
    configureApiClient({ basePath: '', isSuperseded: () => superseded });
    const file = heldParser();
    const read = apiRequest('GET', '/things', file.parser);
    expect(await settled(read)).toBe(false);
    superseded = true;
    configureApiClient({ basePath: '' });
    if (end === 'arrives') file.resolve(thingSchema);
    else file.reject(new TypeError('lost'));
    expect(await settled(read)).toBe(false);
  });

  it('rejects a read as soon as its caller aborts, before the file arrives, also after the session was replaced', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    let superseded = false;
    configureApiClient({ basePath: '', isSuperseded: () => superseded });
    const file = heldParser();
    const caller = new AbortController();
    const read = apiRequest('GET', '/things', file.parser, { signal: caller.signal });
    expect(await settled(read)).toBe(false);
    superseded = true;
    caller.abort();
    expect(await settled(read)).toBe(true);
    expect(((await catchError(read)) as Error).name).toBe('AbortError');
  });

  it.each(['still mounted', 'replaced as well'])('rejects a read aborted in the very turn its file arrives, session %s', async (session) => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    let superseded = false;
    configureApiClient({ basePath: '', isSuperseded: () => superseded });
    const file = heldParser();
    const caller = new AbortController();
    const parse = vi.fn((data: unknown) => thingSchema.parse(data));
    const read = apiRequest('GET', '/things', file.parser, { signal: caller.signal });
    expect(await settled(read)).toBe(false);
    file.resolve(parse);
    queueMicrotask(() => {
      caller.abort();
      superseded = session === 'replaced as well';
    });
    expect(await settled(read)).toBe(true);
    expect(((await catchError(read)) as Error).name).toBe('AbortError');
    expect(parse).not.toHaveBeenCalled();
  });

  it('takes no plain object for a late parser', () => {
    const load = async () => thingSchema;
    // @ts-expect-error -- only an instance is a late parser, so what the types accept is what the client recognises.
    const parser: LazyApiParser<Thing> = { load };
    expect(parser).not.toBeInstanceOf(LazyApiParser);
  });

  it('answers a 304 and a 401 without waiting for the file', async () => {
    global.fetch = mockFetch({ ok: false, status: 304, headers: { etag: 'W/"v1"' } });
    await expect(apiRequest('GET', '/things', heldParser().parser, { ifNoneMatch: 'W/"v1"' })).resolves.toMatchObject({
      status: 304,
      etag: 'W/"v1"',
      data: undefined,
    });

    const onUnauthorized = vi.fn();
    configureApiClient({ basePath: '', onUnauthorized });
    global.fetch = mockFetch({ status: 401, jsonBody: { error: { code: 'auth.session_invalid', message: 'over' } } });
    expect(await catchError(apiRequest('GET', '/things', heldParser().parser))).toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('sends and judges the read under one session, also when loading replaces the mounted one', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    configureApiClient({ basePath: '/first' });
    await apiRequest('GET', '/things', new LazyApiParser(async () => {
      configureApiClient({ basePath: '/second' });
      return thingSchema;
    }));
    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe('/first/things');
  });

  it('takes a ready parser as ready, whatever other members it has', async () => {
    global.fetch = mockFetch({ status: 200, jsonBody: { id: 'x', count: 1 } });
    const load = vi.fn(() => Promise.reject(new TypeError('lost')));
    const ready = { parse: (data: unknown) => thingSchema.parse(data), load, error: 'a member of its own' };
    await expect(apiRequest('POST', '/things', ready)).resolves.toMatchObject({ data: { id: 'x', count: 1 } });
    expect(load).not.toHaveBeenCalled();
    await expect(apiRequest('GET', '/things', new LazyApiParser(async () => ready))).resolves.toMatchObject({ data: { id: 'x', count: 1 } });
  });
});
