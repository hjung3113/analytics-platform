import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRegistry } from '@ap/kernel';
import { testSession } from '@ap/kernel/testing';
import { bootstrapHttpAdapter, bootstrapRequest } from '@ap/http-adapter';
import { askEarlySession, takeEarlySession } from '../early-session';
import { createAssembly } from '../http-assembly';

const PATH = '/api/v1/platform/bootstrap';
const body = () => ({ session: testSession(['platform:view']), publishedMetrics: [], defaultRangeTo: null, sessionVersion: 'v1', csrfToken: 'token' });

type Sent = { url: string; id: string | undefined; signal: AbortSignal | null | undefined };
let sent: Sent[];
/** The last request of any kind. */
let last: { url: string; method: string | undefined } | undefined;
let unhandled: unknown[];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

/** Every request of the page, early or not, goes through the page's own `fetch`. `answers[n]` answers bootstrap read n; the last one repeats.
 * Not a `vi.fn`: it follows the promise it returns, which would hide an unhandled rejection. */
function page(...answers: ((signal: AbortSignal) => Response | Promise<Response>)[]) {
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    last = { url: input, method: init.method };
    if (input !== PATH && !input.endsWith(PATH)) return new Response('', { status: 404 });
    const answer = answers[Math.min(sent.length, answers.length - 1)]!;
    sent.push({ url: input, id: (init.headers as Record<string, string>)['X-Correlation-Id'], signal: init.signal });
    return answer(init.signal!);
  });
}

const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const aborted = () => new DOMException('aborted', 'AbortError');
const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => { signal.addEventListener('abort', () => reject(aborted()), { once: true }); });
/** Headers are here, the body never ends; aborting the request breaks the body, as in a browser. */
const hangBody = (signal: AbortSignal) => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode('{'));
    signal.addEventListener('abort', () => controller.error(aborted()), { once: true });
  },
}));
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
/** The assembly the production build injects, not one put together here. */
const assemble = async () => createAssembly({ registry: createRegistry({ spaces: [], groups: [], menus: [] }) });
const adapterWith = (options = {}) => bootstrapHttpAdapter({ ...options, ...takeEarlySession() });

beforeEach(() => {
  sent = [];
  unhandled = [];
  delete window.__platformEarlySession;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(async () => {
  await settle();
  process.off('unhandledRejection', onUnhandled);
  cleanup();
  vi.unstubAllGlobals();
  expect(unhandled).toEqual([]);
});

describe('one session request in either order (#4550)', () => {
  it('script first: the app uses the early answer, and its next read is an ordinary request', async () => {
    page(() => Response.json(body()), () => Response.json({ ...body(), sessionVersion: 'v2' }));
    askEarlySession();
    expect(sent).toHaveLength(1);
    const { fetch: take, bootstrapCorrelationId } = takeEarlySession();
    const result = await bootstrapHttpAdapter({ fetch: take, bootstrapCorrelationId });
    expect(result.kind).toBe('ready');
    expect(sent).toHaveLength(1);
    expect(bootstrapCorrelationId).toBe(sent[0]!.id);
    await take!(PATH, bootstrapRequest().init);
    expect(sent).toHaveLength(2);
  });

  it('app first: the app asks normally and the late script sends nothing', async () => {
    page(() => Response.json(body()));
    const result = adapterWith();
    askEarlySession();
    expect((await result).kind).toBe('ready');
    askEarlySession();
    expect(sent).toHaveLength(1);
  });

  it('a script that runs twice asks once, and only the first taker gets the answer', async () => {
    page(() => Response.json(body()));
    askEarlySession();
    askEarlySession();
    expect(sent).toHaveLength(1);
    expect(takeEarlySession()).toHaveProperty('fetch');
    expect(takeEarlySession()).toEqual({});
  });
});

describe('same outcome with and without the early request (#4550)', () => {
  const headers = { 'X-Correlation-Id': 'srv-9' };
  const cases: [string, () => Response][] = [
    ['401', () => new Response('', { status: 401 })],
    ['redirect', () => ({ type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), text: async () => '' }) as unknown as Response],
    ['403', () => new Response('', { status: 403, headers })],
    ['429', () => new Response('', { status: 429, headers: { ...headers, 'Retry-After': '30' } })],
    ['503', () => new Response('', { status: 503, headers })],
    ['bad JSON', () => new Response('<html>', { headers })],
  ];
  /** What the real assembly shows or where it goes. */
  const seen = async () => {
    const outcome = await assemble();
    if ('redirect' in outcome) return outcome.redirect;
    if (!('screen' in outcome)) throw new Error('expected a screen or a destination');
    const { container, unmount } = render(<>{outcome.screen}</>);
    const html = container.innerHTML;
    unmount();
    return html;
  };

  it.each(cases)('%s', async (_name, answer) => {
    page(answer);
    const today = await seen();
    expect(sent).toHaveLength(1);
    delete window.__platformEarlySession;
    askEarlySession();
    expect(await seen()).toBe(today);
    expect(sent).toHaveLength(2);
    expect(today).toMatch(/^\/auth\/login\?return_to=|srv-9/);
  });

  it('200 is a ready assembly from the one early request', async () => {
    page(() => Response.json(body()));
    askEarlySession();
    expect(await assemble()).toHaveProperty('adapter');
    expect(sent).toHaveLength(1);
  });
});

describe('failures of the early request (#4550)', () => {
  it.each([['before the headers', hang], ['while the body arrives', hangBody]] as const)('the timeout %s stops it, sends nothing again and shows the id it sent', async (_name, answer) => {
    page(answer);
    askEarlySession();
    const result = await adapterWith({ timeoutMs: 20 });
    expect(result).toEqual({ kind: 'unavailable', correlationId: sent[0]!.id });
    expect(sent[0]!.signal!.aborted).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('a call that is already cancelled stops it and sends nothing', async () => {
    page(hang);
    askEarlySession();
    await expect(takeEarlySession().fetch!(PATH, { ...bootstrapRequest().init, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent[0]!.signal!.aborted).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it.each([['before', true], ['after', false]] as const)('a network failure %s the app takes it falls back to one ordinary request', async (_name, wait) => {
    page(offline, () => Response.json(body()));
    askEarlySession();
    if (wait) await settle();
    expect((await adapterWith()).kind).toBe('ready');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.signal!.aborted).toBe(false);
  });

  it('when the ordinary request fails too, that decides the screen: two requests, no third', async () => {
    page(offline);
    askEarlySession();
    const outcome = await assemble();
    if (!('screen' in outcome)) throw new Error('expected the failure screen');
    render(<>{outcome.screen}</>);
    expect(screen.getByText('서버에 연결할 수 없습니다')).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(screen.getByText(sent[1]!.id!)).toBeInTheDocument();
  });

  it('a failure nobody takes stays silent', async () => {
    page(offline);
    askEarlySession();
    await settle();
    expect(unhandled).toEqual([]);
    expect(sent).toHaveLength(1);
  });
});

describe('a first call that is not the early request (#4550)', () => {
  it.each<[string, string, RequestInit]>([
    ['another base', `https://api.example${PATH}`, {}],
    ['another path', '/api/v1/platform/session-state', {}],
    ['another method', PATH, { method: 'POST' }],
  ])('%s: the early request is stopped and the call goes out as it is', async (_name, url, init) => {
    page(hang, () => Response.json(body()));
    askEarlySession();
    const { fetch: take } = takeEarlySession();
    const response = await take!(url, { ...bootstrapRequest().init, ...init });
    expect(last).toEqual({ url, method: init.method ?? 'GET' });
    expect(response.status).toBe(url.endsWith(PATH) ? 200 : 404);
    expect(sent[0]!.signal!.aborted).toBe(true);
    expect(window.__platformEarlySession).toBe('closed');
  });

  it('an adapter with another base signs in through its own server', async () => {
    page(hang, () => Response.json(body()));
    askEarlySession();
    expect((await adapterWith({ base: 'https://api.example' })).kind).toBe('ready');
    expect(sent.map(call => call.url)).toEqual([PATH, `https://api.example${PATH}`]);
    expect(sent[0]!.signal!.aborted).toBe(true);
  });
});

describe('an early answer nobody takes ends with the adapter\'s own wait (#4550)', () => {
  const WAIT = 30_000;
  /** The answer arrives at once; its body ends `ms` later unless the request is aborted. */
  const slowBody = (ms: number) => (signal: AbortSignal) => new Response(new ReadableStream({
    start(controller) {
      const timer = setTimeout(() => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body())));
        controller.close();
      }, ms);
      signal.addEventListener('abort', () => { clearTimeout(timer); controller.error(aborted()); }, { once: true });
    },
  }));
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['a complete answer', () => Response.json(body())],
    ['no answer yet', hang],
    ['a stalled body', hangBody],
  ] as const)('%s: stopped and removed after the wait, and a later app asks normally, once', async (_name, answer) => {
    page(answer, () => Response.json(body()));
    askEarlySession();
    await vi.advanceTimersByTimeAsync(WAIT - 1);
    expect(sent[0]!.signal!.aborted).toBe(false);
    expect(window.__platformEarlySession).toBeTypeOf('object');
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0]!.signal!.aborted).toBe(true);
    expect(window.__platformEarlySession).toBeUndefined();
    expect((await adapterWith()).kind).toBe('ready');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.id).not.toBe(sent[0]!.id);
  });

  it('taken just before the wait ends: a body that is still arriving is used', async () => {
    page(slowBody(WAIT + 5_000));
    askEarlySession();
    await vi.advanceTimersByTimeAsync(WAIT - 1);
    const result = adapterWith();
    await vi.advanceTimersByTimeAsync(5_001);
    expect((await result).kind).toBe('ready');
    expect(sent[0]!.signal!.aborted).toBe(false);
    expect(window.__platformEarlySession).toBe('closed');
    expect(sent).toHaveLength(1);
  });

  it('taken just before the wait ends: only the adapter\'s own timeout stops a stalled body', async () => {
    page(hangBody);
    askEarlySession();
    await vi.advanceTimersByTimeAsync(WAIT - 1);
    const result = adapterWith();
    await vi.advanceTimersByTimeAsync(WAIT - 1);
    expect(sent[0]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ kind: 'unavailable', correlationId: sent[0]!.id });
    expect(sent[0]!.signal!.aborted).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

describe('the adapter keeps its fetch, not the early answer (#4550)', () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  /** Uses the early request once and returns what outlives it: the fetch the adapter keeps, and weak views of the record and its answer. */
  const used = async (url: string, signal?: AbortSignal) => {
    askEarlySession();
    const record = window.__platformEarlySession;
    if (typeof record !== 'object') throw new Error('expected an early request');
    const weak = [new WeakRef<object>(record), new WeakRef<object>(record.response)];
    const response = await record.response.catch(() => undefined);
    if (response) weak.push(new WeakRef(response));
    const take = takeEarlySession().fetch!;
    await take(url, { ...bootstrapRequest().init, signal }).then(answer => answer.text(), () => undefined);
    return { take, weak };
  };

  it.each<[string, () => Response | Promise<Response>, string, AbortSignal | undefined]>([
    ['a match', () => Response.json(body()), PATH, undefined],
    ['a mismatch', () => Response.json(body()), '/api/v1/platform/session-state', undefined],
    ['a network failure', offline, PATH, undefined],
    ['an abort', () => Response.json(body()), PATH, AbortSignal.abort()],
  ])('after %s', async (_name, answer, url, signal) => {
    page(answer);
    const { take, weak } = await used(url, signal);
    await settle();
    collect();
    expect(weak.map(ref => ref.deref())).toEqual(weak.map(() => undefined));
    expect(take).toBeTypeOf('function');
  });

  it('a failed early request leaves no listener on the caller\'s signal', async () => {
    page(offline, () => Response.json(body()));
    askEarlySession();
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    await takeEarlySession().fetch!(PATH, { ...bootstrapRequest().init, signal });
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1]);
  });
});
