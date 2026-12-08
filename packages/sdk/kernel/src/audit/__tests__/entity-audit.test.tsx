import { act, cleanup, render, screen, within } from '@testing-library/react';
import { Suspense, use, useState } from 'react';
import { groupId, spaceId, type ApiResponse, type AuditEvent, type EntityAuditPage, type EntityAuditRequest, type PlatformAdapter, type Session } from '@ap/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { I18nProvider } from '../../i18n';
import { PlatformProvider } from '../../platform/platform';
import { useEntityAudit } from '../../query/query';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, settleQueries, testAdapter, testSession, testSpace } from '../../testing';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

const ev = (id: string, minute: number): AuditEvent => ({
  id, at: `2026-09-01T00:${String(minute).padStart(2, '0')}:00.000Z`, actor: 'park.seo', action: 'update', source: 'user', target: { type: 'metric', id: 'm', scopeId: null },
});
const ok = (data: EntityAuditPage, correlationId = 'c'): ApiResponse<EntityAuditPage> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId });
const fail = (outcome: 'error' | 'forbidden', message = 'x'): ApiResponse<EntityAuditPage> => ({ outcome, data: null, assessments: [], trust: null, correlationId: 'corr-fail', message });

type Handler = (req: EntityAuditRequest, signal: AbortSignal | undefined, call: number) => Promise<ApiResponse<EntityAuditPage>>;

function fixture(handler: Handler) {
  const make = (id: string): Session => testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } });
  const sessions = { a: make('user-a'), b: make('user-b') };
  let current: Session = sessions.a;
  const listeners = new Set<() => void>();
  const requests: { req: EntityAuditRequest; signal: AbortSignal | undefined }[] = [];
  const adapter: PlatformAdapter = testAdapter({
    entityAudit: vi.fn((req: EntityAuditRequest, signal?: AbortSignal) => { requests.push({ req, signal }); return handler(req, signal, requests.length); }),
    session: () => current,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return { adapter, requests, switchTo: (key: keyof typeof sessions) => { current = sessions[key]; listeners.forEach(l => l()); } };
}

type Seen = {
  more: ReturnType<typeof useEntityAudit>['timeline']['more'];
  refetch: () => void;
  query: ReturnType<typeof useEntityAudit>['query'];
};
function Probe({ id = 'm', onSeen }: { id?: string; onSeen: (s: Seen) => void }) {
  const [, force] = useState(0);
  const { query, timeline } = useEntityAudit({ type: 'metric', id, scopeId: null });
  onSeen({ more: timeline.more, refetch: query.refetch, query });
  return <>
    <p data-testid="events">{timeline.events.map(e => e.id).join(',')}</p>
    <p data-testid="status">{timeline.more.status}</p>
    <p data-testid="added">{timeline.more.last ? `${timeline.more.last.seq}/${timeline.more.last.added}/${timeline.more.last.firstId}` : '-'}</p>
    <p data-testid="error">{timeline.more.error ? `${timeline.more.error.outcome}:${timeline.more.error.message}` : '-'}</p>
    <p data-testid="first">{query.response?.data?.events.map(e => e.id).join(',') ?? '-'}</p>
    <button type="button" data-testid="rerender" onClick={() => force(n => n + 1)}>r</button>
  </>;
}

function mount(f: ReturnType<typeof fixture>, id?: string) {
  let seen!: Seen;
  const view = render(<I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}><Probe id={id} onSeen={s => { seen = s; }} /></PlatformProvider></I18nProvider>);
  return { seen: () => seen, rerender: (nextId: string) => view.rerender(<I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}><Probe id={nextId} onSeen={s => { seen = s; }} /></PlatformProvider></I18nProvider>) };
}
const text = (id: string) => screen.getByTestId(id).textContent;
const flush = settleQueries;

/** Pages by cursor: undefined → first, 'c1' → second, 'c2' → third. */
const PAGES: Record<string, EntityAuditPage> = {
  first: { events: [ev('e5', 5), ev('e4', 4)], nextCursor: 'c1' },
  c1: { events: [ev('e3', 3), ev('e2', 2)], nextCursor: 'c2' },
  c2: { events: [ev('e1', 1)], nextCursor: null },
};
const paged: Handler = async req => ok(PAGES[req.cursor ?? 'first']!);

function mountPeers(f: ReturnType<typeof fixture>) {
  let a!: Seen;
  let b!: Seen;
  render(<I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
    <section aria-label="First reader"><Probe onSeen={s => { a = s; }} /></section>
    <section aria-label="Second reader"><Probe onSeen={s => { b = s; }} /></section>
  </PlatformProvider></I18nProvider>);
  return { a: () => a, b: () => b, peer: within(screen.getByRole('region', { name: 'Second reader' })) };
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); });

describe('useEntityAudit (ADR-0085)', () => {
  it('reads the first page without a cursor, appends older pages on load and ends at a null cursor', async () => {
    const f = fixture(paged);
    const m = mount(f);
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('idle');
    expect('cursor' in f.requests[0]!.req).toBe(false);

    act(() => m.seen().more.load());
    expect(text('status')).toBe('loading');
    await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
    expect(f.requests[1]!.req.cursor).toBe('c1');
    act(() => m.seen().more.load());
    await flush();
    expect(text('events')).toBe('e5,e4,e3,e2,e1');
    expect(text('status')).toBe('end');
    act(() => m.seen().more.load());
    await flush();
    expect(f.requests).toHaveLength(3);
  });

  it('reads a first page without a nextCursor key as the whole list', async () => {
    const f = fixture(async () => ok({ events: [ev('e1', 1)] }));
    mount(f);
    await flush();
    expect(text('status')).toBe('end');
    expect(text('added')).toBe('-');
  });

  it('gives every successful load a new last with seq + 1, also for a second batch of the same size', async () => {
    const f = fixture(async req => ok(req.cursor === undefined ? PAGES.first! : req.cursor === 'c1' ? { events: [ev('e3', 3), ev('e2', 2)], nextCursor: 'c9' } : { events: [ev('f2', 7), ev('f1', 6)], nextCursor: null }));
    const m = mount(f);
    await flush();
    const lasts: unknown[] = [];
    act(() => m.seen().more.load()); await flush();
    lasts.push(m.seen().more.last);
    act(() => m.seen().more.load()); await flush();
    lasts.push(m.seen().more.last);
    expect(lasts[0]).toEqual({ seq: 1, added: 2, firstId: 'e3' });
    expect(lasts[1]).toEqual({ seq: 2, added: 2, firstId: 'f2' });
    expect(lasts[0]).not.toBe(lasts[1]);
  });

  it('drops events whose id is already listed and counts only the new ones', async () => {
    const f = fixture(async req => ok(req.cursor === undefined ? PAGES.first! : { events: [ev('e4', 4), ev('e3', 3)], nextCursor: null }));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3');
    expect(text('added')).toBe('1/1/e3');
  });

  it('keeps the list on a failed load and retries the same cursor; the retry success clears the error', async () => {
    let calls = 0;
    const f = fixture(async req => {
      if (req.cursor === 'c1' && ++calls === 1) return fail('error', 'boom');
      return ok(PAGES[req.cursor ?? 'first']!);
    });
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('error');
    expect(text('error')).toBe('error:boom');
    expect(m.seen().more.error?.correlationId).toBe('corr-fail');
    act(() => m.seen().more.load()); await flush();
    expect(f.requests.map(r => r.req.cursor)).toEqual([undefined, 'c1', 'c1']);
    expect(text('events')).toBe('e5,e4,e3,e2');
    expect(text('error')).toBe('-');
  });

  it('turns a rejected request into an error state', async () => {
    const f = fixture(async req => { if (req.cursor) throw new Error('network'); return ok(PAGES.first!); });
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('status')).toBe('error');
    expect(text('error')).toContain('network');
  });

  it('blocks load after forbidden', async () => {
    const f = fixture(async req => req.cursor ? fail('forbidden', 'No permission') : ok(PAGES.first!));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('error')).toBe('forbidden:No permission');
    act(() => m.seen().more.load()); await flush();
    expect(f.requests).toHaveLength(2);
  });

  it('drops every page already read, the first included, when a later page is forbidden', async () => {
    const f = fixture(async req => req.cursor === 'c2' ? fail('forbidden', 'No permission') : ok(PAGES[req.cursor ?? 'first']!));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
    act(() => m.seen().more.load()); await flush();
    expect(text('error')).toBe('forbidden:No permission');
    expect(text('events')).toBe('');
  });

  it('keeps a denial through a pending first-page refetch and reopens only on a fresh success', async () => {
    let release!: (r: ApiResponse<EntityAuditPage>) => void;
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return fail('forbidden', 'No permission');
      if (call === 1) return ok(PAGES.first!);
      return new Promise(resolve => { release = resolve; });
    });
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('');
    expect(text('first')).toBe('');
    act(() => m.seen().refetch()); await flush();
    expect(f.requests.filter(r => r.req.cursor === undefined)).toHaveLength(2);
    expect(text('events')).toBe('');
    expect(text('first')).toBe('');
    expect(text('error')).toBe('forbidden:No permission');
    await act(async () => { release(ok(PAGES.first!)); }); await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('error')).toBe('-');
  });

  it('shows a successful recovery that settles while the Provider is hidden by Suspense', async () => {
    let finishRecovery!: (response: ApiResponse<EntityAuditPage>) => void;
    const recovery = new Promise<ApiResponse<EntityAuditPage>>(resolve => { finishRecovery = resolve; });
    let reveal!: () => void;
    const waitingForReveal = new Promise<void>(resolve => { reveal = resolve; });
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return fail('forbidden', 'No permission');
      return call === 1 ? ok(PAGES.first!) : recovery;
    });
    let seen!: Seen;
    function Suspend({ waiting }: { waiting: boolean }) {
      if (waiting) use(waitingForReveal);
      return null;
    }
    const tree = (waiting: boolean) => <Suspense fallback={<p>Waiting for reveal</p>}>
      <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
        <Probe onSeen={value => { seen = value; }} /><Suspend waiting={waiting} />
      </PlatformProvider></I18nProvider>
    </Suspense>;
    const { rerender } = render(tree(false));
    await flush();
    act(() => seen.more.load()); await flush();
    expect(text('error')).toBe('forbidden:No permission');
    act(() => seen.refetch()); await flush();
    expect(f.requests.map(({ req }) => req.cursor)).toEqual([undefined, 'c1', undefined]);

    await act(async () => { rerender(tree(true)); });
    expect(screen.getByText('Waiting for reveal')).toBeVisible();
    await act(async () => { finishRecovery(ok({ events: [ev('fresh', 6)] })); });
    await flush();
    expect(screen.getByText('Waiting for reveal')).toBeVisible();
    await act(async () => { reveal(); });

    expect(screen.queryByText('Waiting for reveal')).toBeNull();
    expect(f.requests).toHaveLength(3);
    expect(text('events')).toBe('fresh');
    expect(text('first')).toBe('fresh');
    expect(text('error')).toBe('-');
  });

  it('does not let a load captured before the denial clear it', async () => {
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return call === 2 ? fail('forbidden', 'No permission') : ok(PAGES.c1!);
      return call === 1 ? ok(PAGES.first!) : new Promise(() => undefined);
    });
    const m = mount(f);
    await flush();
    const stale = m.seen().more.load;
    act(() => stale()); await flush();
    expect(text('events')).toBe('');
    act(() => stale()); await flush();
    expect(text('events')).toBe('');
    expect(text('status')).toBe('error');
  });

  it('does not hand a denied first page to the next reader of the same key', async () => {
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return fail('forbidden', 'No permission');
      return call === 1 ? ok(PAGES.first!) : new Promise(() => undefined);
    });
    let seen!: Seen;
    function Toggle() {
      const [shown, setShown] = useState(true);
      return <>
        <button type="button" data-testid="toggle" onClick={() => setShown(v => !v)}>t</button>
        {shown && <Probe onSeen={s => { seen = s; }} />}
      </>;
    }
    render(<I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}><Toggle /></PlatformProvider></I18nProvider>);
    await flush();
    act(() => seen.more.load()); await flush();
    expect(text('events')).toBe('');
    act(() => screen.getByTestId('toggle').click());
    act(() => screen.getByTestId('toggle').click());
    await flush();
    expect(text('events')).toBe('');
    expect(text('first')).toBe('-');
  });

  it('keeps A denied after switching to pending B and back to pending A', async () => {
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return fail('forbidden', 'No permission');
      return call === 1 ? ok(PAGES.first!) : new Promise(() => undefined);
    });
    const m = mount(f, 'a');
    await flush();
    act(() => m.seen().more.load()); await flush();
    m.rerender('b'); await flush();
    expect(text('error')).toBe('-');
    m.rerender('a'); await flush();
    expect(f.requests.map(r => [r.req.id, r.req.cursor])).toEqual([['a', undefined], ['a', 'c1'], ['b', undefined], ['a', undefined]]);
    expect(text('events')).toBe('');
    expect(text('first')).not.toContain('e5');
    expect(text('error')).toBe('forbidden:No permission');
  });

  it('keeps the mask after query.cancel pauses a pending first-page refetch', async () => {
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor) return fail('forbidden', 'No permission');
      return call === 1 ? ok(PAGES.first!) : new Promise(() => undefined);
    });
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    act(() => m.seen().refetch()); await flush();
    expect(text('events')).toBe('');
    act(() => m.seen().query.cancel!()); await flush();
    expect(f.requests[2]?.signal?.aborted).toBe(true);
    expect(text('events')).toBe('');
    expect(text('first')).not.toContain('e5');
    expect(text('error')).toBe('forbidden:No permission');
  });

  it('masks both results in a mounted peer and blocks its captured load', async () => {
    const f = fixture(async req => req.cursor ? fail('forbidden', 'No permission') : ok(PAGES.first!));
    const m = mountPeers(f);
    await flush();
    const stale = m.b().more.load;
    expect(m.peer.getByTestId('events')).toHaveTextContent('e5,e4');
    act(() => m.a().more.load()); await flush();
    expect(m.peer.getByTestId('events')).toBeEmptyDOMElement();
    expect(m.peer.getByTestId('first')).not.toHaveTextContent('e5');
    expect(m.peer.getByTestId('error')).toHaveTextContent('forbidden:No permission');
    act(() => stale()); await flush();
    expect(f.requests).toHaveLength(2);
  });

  it('withholds previousResult through a failed first-page refetch and restores rows after a successful retry', async () => {
    let finishRefetch!: (response: ApiResponse<EntityAuditPage>) => void;
    const f = fixture(async (req, _signal, call) => {
      if (req.cursor === 'c2') return fail('forbidden', 'No permission');
      if (call === 4) return new Promise(resolve => { finishRefetch = resolve; });
      return ok(PAGES[req.cursor ?? 'first']!);
    });
    const m = mountPeers(f);
    await flush();
    act(() => m.a().more.load()); await flush();
    act(() => m.a().more.load()); await flush();
    act(() => m.b().refetch()); await flush();
    expect(f.requests.map(r => r.req.cursor)).toEqual([undefined, 'c1', 'c2', undefined]);
    await act(async () => { finishRefetch(fail('error', 'Unavailable')); }); await flush();
    expect(m.b().query.response?.outcome).toBe('error');
    expect(m.b().query.previousResult).toBeUndefined();
    expect(m.a().query.previousResult).toBeUndefined();
    expect(m.peer.getByTestId('events')).toBeEmptyDOMElement();
    expect(m.peer.getByTestId('error')).toHaveTextContent('forbidden:No permission');
    act(() => m.b().refetch()); await flush();
    expect(m.peer.getByTestId('events')).toHaveTextContent('e5,e4');
    expect(m.b().query.response?.data?.events.map(e => e.id)).toEqual(['e5', 'e4']);
    expect(m.a().query.response?.data?.events.map(e => e.id)).toEqual(['e5', 'e4']);
  });

  it('errors instead of advancing when nextCursor repeats the cursor it was sent or one already seen', async () => {
    const f = fixture(async req => req.cursor === undefined ? ok(PAGES.first!) : req.cursor === 'c1' ? ok({ events: [ev('e3', 3)], nextCursor: 'c1' }) : ok({ events: [], nextCursor: null }));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('status')).toBe('error');
    expect(text('error')).toBe('error:Cursor did not advance');
    expect(text('events')).toBe('e5,e4');
  });

  it('starts again from the first page and aborts an in-flight load when the ref changes', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const f = fixture(async (req, _signal, call) => {
      if (call === 2) { await gate; return ok(PAGES.c1!); }
      return ok(req.cursor === undefined ? PAGES.first! : PAGES.c1!);
    });
    const m = mount(f, 'm');
    await flush();
    act(() => m.seen().more.load());
    expect(text('status')).toBe('loading');
    m.rerender('other');
    expect(f.requests[1]!.signal?.aborted).toBe(true);
    release();
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('idle');
    expect(text('added')).toBe('-');
    expect('cursor' in f.requests[2]!.req).toBe(false);
  });

  it('drops appended pages when the user changes', async () => {
    const f = fixture(paged);
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
    act(() => f.switchTo('b'));
    expect(text('events')).toBe('');
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('added')).toBe('-');
  });

  it('drops appended pages when the same ref is read again', async () => {
    const f = fixture(paged);
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    act(() => m.seen().refetch());
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('idle');
    expect(text('added')).toBe('-');
    expect('cursor' in f.requests[2]!.req).toBe(false);
  });

  it('hides the appended pages while the first page is read again, and drops them when it lands', async () => {
    let release: (() => void) | null = null;
    let firstCalls = 0;
    const f = fixture(async req => {
      if (req.cursor) return ok(PAGES[req.cursor]!);
      firstCalls += 1;
      if (firstCalls === 1) return ok(PAGES.first!);
      await new Promise<void>(resolve => { release = resolve; });
      return ok(PAGES.first!);
    });
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
    act(() => m.seen().refetch());
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('added')).toBe('-');
    act(() => release?.()); await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('idle');
  });

  it('drops the appended pages when the adapter answers the refetch with the identical response object', async () => {
    const same = ok(PAGES.first!);
    const f = fixture(async req => (req.cursor ? ok(PAGES[req.cursor]!) : same));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
    act(() => m.seen().refetch());
    await flush();
    expect(text('events')).toBe('e5,e4');
    expect(text('status')).toBe('idle');
    expect(text('added')).toBe('-');
    act(() => m.seen().more.load()); await flush();
    expect(text('events')).toBe('e5,e4,e3,e2');
  });

  it('aborts an in-flight load on unmount', async () => {
    const f = fixture(async req => req.cursor ? new Promise<ApiResponse<EntityAuditPage>>(() => {}) : ok(PAGES.first!));
    const m = mount(f);
    await flush();
    act(() => m.seen().more.load());
    cleanup();
    expect(f.requests[1]!.signal?.aborted).toBe(true);
  });

  it('ignores a second load while one is in flight', async () => {
    const f = fixture(paged);
    const m = mount(f);
    await flush();
    act(() => { m.seen().more.load(); m.seen().more.load(); });
    await flush();
    expect(f.requests).toHaveLength(2);
  });
});
