import { readFileSync } from 'node:fs';
import { URL as FileURL } from 'node:url';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useEffect, useLayoutEffect } from 'react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { addressStateId, ADDRESS_STATE_TTL_MS, carrySetId, groupId, type AddressStateStore } from '@ap/contracts';
import { ADDRESS_CACHE_LIMITS, createAddressStateCache } from '../../context/address-state-cache';
import { createAddressStateLocation } from '../../context/address-state-location';
import { createBasePathLocation, createBrowserLocation, type PlatformLocation } from '../../context/location';
import { useHostPlatform, useLeaveRequest, useShareArrival } from '../../host';
import { I18nProvider } from '../../i18n';
import { useUnsavedGuard } from '../../index';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { PlatformProvider } from '../PlatformProvider';

const vectors = JSON.parse(readFileSync(new FileURL('../../../../contracts/src/links/__fixtures__/address-state-vectors.json', import.meta.url), 'utf8')) as {
  name: string; href: string; suffix: string; count: number; id: string;
}[];

const group = groupId('overview');
const menu = testMenu({
  id: 'report', path: '/report', aliases: ['/mars/old-report'], context: noContext,
  pageKeys: ['tag', 'filter'], hiddenPageKeys: ['filter'], repeatedPageKeys: ['tag'],
});
const other = testMenu({ id: 'other', path: '/other', primary: false, context: noContext });
const space = testSpace({ homeMenuId: menu.id });
const declarations = {
  spaces: [space],
  groups: [{ id: group, label: { ko: '그룹', en: 'Group' }, icon: House, space: space.id }],
  menus: [menu, other],
};
const registry = createRegistry(declarations);
const href = '/mars/report?v=1&tag=one&filter=private';
const path = '/mars/report';
const short = (logical: string, visible = logical.split('?')[0]) => visible + '?s=' + addressStateId(logical);
const visible = () => window.location.pathname + window.location.search;
const unavailable = { ok: false, reason: 'unavailable' } as const;
const opened = (logical: string) => ({ ok: true, value: { href: logical } } as const);
const stored = (logical: string) => ({ ok: true, value: { id: addressStateId(logical) } } as const);
const session = testSession(['platform:view']);

/** A separate tab shares the durable cache and can write without moving the rendered tab's address. */
function independentLocation(): PlatformLocation {
  let address: string | null = null;
  let state: unknown;
  return {
    ...createBrowserLocation(),
    read: () => address,
    readState: () => state,
    push: (href, pushed) => { address = href; state = pushed; },
    replace: (href, options) => { address = href; state = options?.state; },
  };
}

function mount(startAt: string, options: { store?: Partial<AddressStateStore>; dirty?: boolean; userId?: string; location?: PlatformLocation; registry?: typeof registry } = {}) {
  window.history.replaceState(null, '', startAt);
  const location = options.location ?? createBrowserLocation();
  const replace = vi.spyOn(location, 'replace');
  const store: AddressStateStore = { put: vi.fn(async logical => stored(logical)), open: vi.fn(async () => unavailable), ...options.store };
  const menuQuery = vi.fn();
  let frame: ReturnType<typeof useHostPlatform>;
  let state: ReturnType<typeof useShareArrival>;
  let leave: ReturnType<typeof useLeaveRequest>;
  function Probe() {
    frame = useHostPlatform();
    state = useShareArrival();
    leave = useLeaveRequest();
    useUnsavedGuard(options.dirty === true && frame.route?.menu.id === 'other');
    const target = frame.route?.menu.id;
    useEffect(() => { if (target) menuQuery(target); }, [target]);
    return null;
  }
  const currentSession = options.userId ? testSession(['platform:view'], { user: { id: options.userId } }) : session;
  const adapter = testAdapter({ session: () => currentSession });
  const rendered = render(<I18nProvider><PlatformProvider registry={options.registry ?? registry} adapter={adapter} location={location} addressMode="state" addressStates={store}>
    <Probe />
  </PlatformProvider></I18nProvider>);
  return { ...rendered, frame: () => frame, state: () => state, leave: () => leave, menuQuery, replace, store };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

function mountWithNotices(options: { mode: 'v1' | 'state'; put?: AddressStateStore['put']; open?: AddressStateStore['open'] }) {
  window.history.replaceState(null, '', href);
  let currentSession = session;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => currentSession,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const store: AddressStateStore = {
    put: options.put ?? vi.fn(async logical => stored(logical)),
    open: options.open ?? vi.fn(async () => unavailable),
  };
  const mounted = vi.fn();
  let host!: ReturnType<typeof useHostPlatform>;
  function Screen() {
    host = useHostPlatform();
    useShareArrival();
    useEffect(() => { mounted(); }, []);
    return <input aria-label="Local draft" defaultValue="" />;
  }
  const rendered = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}
    addressMode={options.mode} addressStates={store}><Screen /></PlatformProvider></I18nProvider>);
  return {
    host: () => host, mounted, input: () => rendered.getByRole('textbox'),
    notice(next = currentSession) {
      act(() => {
        currentSession = next;
        for (const listener of listeners) listener();
      });
    },
  };
}

it.each(['v1', 'state'] as const)('keeps the main screen and its local draft after a session notice in %s mode', mode => {
  const screen = mountWithNotices({ mode });
  const location = screen.host().location;
  fireEvent.change(screen.input(), { target: { value: 'draft' } });
  screen.notice(testSession(['platform:view']));
  expect(screen.host().revision).toBe(1);
  expect(screen.mounted).toHaveBeenCalledOnce();
  expect(screen.host().location).toBe(location);
  expect(screen.input()).toHaveValue('draft');
});

it('does not acknowledge a put or release its copy across a session notice', async () => {
  let finishOldPut!: () => void;
  let finishNewPut!: () => void;
  const put = vi.fn<AddressStateStore['put']>()
    .mockImplementationOnce(logical => new Promise(resolve => { finishOldPut = () => resolve(stored(logical)); }))
    .mockImplementationOnce(logical => new Promise(resolve => { finishNewPut = () => resolve(stored(logical)); }));
  const screen = mountWithNotices({ mode: 'state', put });
  const oldCopy = screen.host().ensureAddressStored!();
  const rejected = expect(oldCopy).rejects.toThrow('Address changed while storing');
  await waitFor(() => expect(put).toHaveBeenCalledOnce());
  screen.notice();
  await rejected;
  const newCopy = screen.host().ensureAddressStored!();
  const copied = vi.fn();
  void newCopy.then(copied, copied);
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
  await act(async () => finishOldPut());
  expect(copied).not.toHaveBeenCalled();
  finishNewPut();
  await expect(newCopy).resolves.toContain(short(href));
});

it('rechecks permission before sending a queued address after a grant change', async () => {
  vi.useFakeTimers();
  try {
    const put = vi.fn<AddressStateStore['put']>(async logical => stored(logical));
    const screen = mountWithNotices({ mode: 'state', put });
    expect(visible()).toBe(short(href));
    screen.notice(testSession([]));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(put).not.toHaveBeenCalled();
    screen.notice(testSession(['platform:view']));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(put).toHaveBeenCalledWith(href, expect.objectContaining({ id: addressStateId(href) }));
  } finally {
    vi.useRealTimers();
  }
});

it('opens a short address anew for a different user without reusing the previous user’s cache', async () => {
  const open = vi.fn<AddressStateStore['open']>(async () => unavailable);
  const screen = mountWithNotices({ mode: 'state', open });
  expect(screen.host().url).toBe(href);
  screen.notice(testSession(['platform:view'], { user: { id: 'other-user' } }));
  expect(screen.host().url).toBe(short(href));
  await waitFor(() => expect(open).toHaveBeenCalledWith(addressStateId(href), expect.any(AbortSignal)));
});

const restrictedRegistry = createRegistry({ ...declarations, menus: [{ ...menu, permission: 'console:access' }, other] });

function mountAddressPolicy(startAt: string, options: {
  layout?: (host: ReturnType<typeof useHostPlatform>) => void;
  put?: AddressStateStore['put'];
  location?: PlatformLocation;
  session?: typeof session;
} = {}) {
  window.history.replaceState(null, '', startAt);
  let currentSession = options.session ?? session;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => currentSession,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const store = {
    open: vi.fn<AddressStateStore['open']>(async () => unavailable),
    put: options.put ?? vi.fn<AddressStateStore['put']>(async logical => stored(logical)),
  };
  let host!: ReturnType<typeof useHostPlatform>;
  function Probe() {
    const current = useHostPlatform();
    useShareArrival();
    useLayoutEffect(() => { host = current; options.layout?.(current); }, [current]);
    return null;
  }
  type Assembly = { registry?: typeof registry; location?: PlatformLocation; mode?: 'state' | 'v1' };
  const tree = ({ registry: currentRegistry = registry, location = options.location, mode = 'state' }: Assembly = {}) =>
    <I18nProvider><PlatformProvider registry={currentRegistry} adapter={adapter}
      location={location} addressMode={mode} addressStates={store}><Probe /></PlatformProvider></I18nProvider>;
  const rendered = render(tree());
  return {
    host: () => host, store,
    update: (assembly: Assembly) => rendered.rerender(tree(assembly)),
    notice(next: typeof session) {
      act(() => {
        currentSession = next;
        for (const listener of listeners) listener();
      });
    },
  };
}

function seedAddress(location: PlatformLocation, userId: string) {
  const cache = createAddressStateCache(location.absoluteUrl('/'), userId);
  cache.set(addressStateId(href), { href, usedAt: Date.now(), acknowledgedAt: null, pending: true });
  return cache;
}

it('withdraws the host address and VOC context inputs on revocation and restores them on regrant', async () => {
  const logical = href + '&selectedEquipmentIds=e1';
  const screen = mountAddressPolicy(logical);
  const logicalLocation = screen.host().location;
  expect(screen.host().page).toContainEqual(['filter', 'private']);
  expect(screen.host().global.selection).toEqual(['e1']);
  screen.notice(testSession([]));
  expect(screen.host()).toMatchObject({ url: short(logical), appliedUrl: short(logical), route: null, page: [] });
  expect(screen.host().global.selection).toBeNull();
  expect(screen.host().location).toBe(logicalLocation);
  await act(async () => {});
  screen.store.open.mockClear();
  screen.notice(testSession(['platform:view']));
  expect(screen.host().url).toBe(logical);
  expect(screen.host().route?.menu.id).toBe(menu.id);
  expect(screen.host().page).toContainEqual(['filter', 'private']);
  expect(screen.host().global.selection).toEqual(['e1']);
  await act(async () => {});
  expect(screen.store.open).not.toHaveBeenCalled();
});

it('rejects a copy and leaves its row pending when a Registry-only swap revokes the issuing policy', async () => {
  let finishPut!: () => void;
  const put = vi.fn<AddressStateStore['put']>(logical => new Promise(resolve => { finishPut = () => resolve(stored(logical)); }));
  const screen = mountAddressPolicy(href, { put });
  const copy = screen.host().ensureAddressStored!().then(
    url => ({ url }), (error: unknown) => ({ error }),
  );
  await waitFor(() => expect(put).toHaveBeenCalledOnce());
  screen.update({ registry: restrictedRegistry });
  await act(async () => finishPut());
  const cache = createAddressStateCache(screen.host().location.absoluteUrl('/'), session.user.id);
  expect({ copy: await copy, row: cache.get(addressStateId(href)) }).toMatchObject({
    copy: { error: expect.any(Error) }, row: { acknowledgedAt: null, pending: true },
  });
});

it.each(['Registry', 'session'] as const)('blocks logical reads and writes in a child layout effect when the %s revokes access', policy => {
  const replacement = path + '?v=1&filter=layout-write';
  let layoutRead: string | null | undefined;
  let previousSetPage: ReturnType<typeof useHostPlatform>['setPage'] | undefined;
  const screen = mountAddressPolicy(href, { layout: host => {
    if (host.canOpen(menu.id)) { previousSetPage = host.setPage; return; }
    if (layoutRead !== undefined) return;
    layoutRead = host.location.read();
    previousSetPage?.({ filter: 'stale-callback-write' });
    host.location.replace(replacement);
  } });
  if (policy === 'Registry') screen.update({ registry: restrictedRegistry });
  else screen.notice(testSession([]));
  const cache = createAddressStateCache(screen.host().location.absoluteUrl('/'), session.user.id);
  expect({ layoutRead, visible: visible(), row: cache.get(addressStateId(replacement)) }).toEqual({
    layoutRead: short(href), visible: short(href), row: undefined,
  });
});

it('restores the new user’s own cached row on the first render without opening it on the server', async () => {
  const location = createBrowserLocation();
  const next = testSession(['platform:view'], { user: { id: 'new-user' } });
  seedAddress(location, next.user.id);
  const renderedForNewUser: string[] = [];
  const screen = mountAddressPolicy(href, { location, layout: host => {
    if (host.user.id === next.user.id) renderedForNewUser.push(host.url);
  } });
  screen.notice(next);
  expect(renderedForNewUser[0]).toBe(href);
  expect(screen.host().page).toContainEqual(['filter', 'private']);
  await act(async () => {});
  expect(screen.store.open).not.toHaveBeenCalled();
});

it('prefers a now-admitted local row when permission is granted on a cold short address', async () => {
  const location = createBrowserLocation();
  seedAddress(location, session.user.id);
  const screen = mountAddressPolicy(short(href), { location, session: testSession([]) });
  expect(screen.host().url).toBe(short(href));
  await act(async () => {});
  screen.store.open.mockClear();
  screen.notice(session);
  expect(screen.host().url).toBe(href);
  await act(async () => {});
  expect(screen.store.open).not.toHaveBeenCalled();
});

it.each([
  ['another user', 'state', 'new-user'],
  ['another user and v1 mode', 'v1', 'new-user'],
  ['v1 mode with the same user', 'v1', session.user.id],
] as const)('clears the previous state cache when switching to %s', (_label, mode, userId) => {
  const previous = createBasePathLocation('/previous');
  const cache = seedAddress(previous, session.user.id);
  const screen = mountAddressPolicy(previous.href(short(href)), { location: previous });
  expect(cache.get(addressStateId(href))?.pending).toBe(true);
  act(() => {
    screen.notice(testSession(['platform:view'], { user: { id: userId } }));
    screen.update({ mode });
  });
  expect(cache.all()).toEqual([]);
});

it.each(vectors)('pins the UTF-8 hash vector $name', ({ href: value, suffix, count, id }) => {
  expect(addressStateId(value + suffix.repeat(count))).toBe(id);
});

it('commits hidden pairs in the logical address and id', () => {
  const { frame } = mount(path + '?v=1&tag=one');
  act(() => { frame().setPage({ filter: 'private' }); });
  expect(frame().url).toBe(href);
  expect(visible()).toBe(short(href));
  expect(window.history.state.apAddr).toEqual({ v: 1, href });
});

it('waits for a cold open before alias rewrite, materialization or menu queries', async () => {
  let answer!: (value: ReturnType<typeof opened>) => void;
  const open = vi.fn<AddressStateStore['open']>(() => new Promise(resolve => { answer = resolve; }));
  const raw = short(href, '/mars/old-report');
  const { replace, frame, menuQuery, state } = mount(raw, { store: { open } });
  expect(state().kind).toBe('loading');
  expect(frame().route).toBeNull();
  expect(menuQuery).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(visible()).toBe(raw);
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  await act(async () => answer(opened(href)));
  await waitFor(() => expect(frame().url).toBe(href));
  expect(menuQuery).toHaveBeenCalledWith(menu.id);
  expect(visible()).toBe(short(href));
});

it('opens a cold address with a receiver-dependent location', async () => {
  const browser = createBrowserLocation();
  const location: PlatformLocation = {
    ...browser,
    read() { return this === location ? browser.read() : null; },
  };
  const { frame, state } = mount(short(href), { location, store: { open: async () => opened(href) } });
  await waitFor(() => expect(frame().url).toBe(href));
  expect(state().kind).toBe('done');
  expect(window.history.state.apAddr).toEqual({ v: 1, href });
});

it('opens a cold address from an href-only response', async () => {
  const { frame, state } = mount(short(href), { store: { open: async () => ({ ok: true, value: { href } }) } });
  await waitFor(() => expect(state().kind).toBe('done'));
  expect(frame().url).toBe(href);
});

it.each(['removed menu', 'inaccessible menu'])('refuses an href-only response for a %s without committing', async kind => {
  const targetRegistry = createRegistry({
    ...declarations,
    menus: kind === 'removed menu' ? [menu] : [menu, { ...other, permission: 'console:access' }],
  });
  const logical = '/mars/other?v=1';
  const raw = short(logical);
  const open = vi.fn<AddressStateStore['open']>(async () => ({ ok: true, value: { href: logical } }));
  const { frame, state, replace } = mount(raw, { registry: targetRegistry, store: { open } });
  await waitFor(() => expect(state()).toEqual({ kind: 'unavailable', fallbackHref: undefined }));
  expect(open).toHaveBeenCalledWith(addressStateId(logical), expect.any(AbortSignal));
  expect(frame().route).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  expect(visible()).toBe(raw);
});

it('resolves a browser-created popstate entry with null state through the local tier', () => {
  const { frame, store } = mount(href);
  act(() => { frame().navigate('/mars/other'); });
  window.history.replaceState(null, '', short(href) + '#browser-fragment');
  act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  expect(frame().url).toBe(href);
  expect(store.open).not.toHaveBeenCalled();
});

it.each(['online', 'reload'] as const)('retries a failed outbox put via %s and lets another browser open it', async recovery => {
  const rows = new Map<string, string>();
  const put = vi.fn<AddressStateStore['put']>(async logical => {
    rows.set(addressStateId(logical), logical);
    return stored(logical);
  }).mockRejectedValueOnce(new Error('offline'));
  const open = vi.fn<AddressStateStore['open']>(async id => {
    const logical = rows.get(id);
    return logical ? opened(logical) : unavailable;
  });
  const first = mount(href, { store: { put, open } });
  await waitFor(() => expect(put).toHaveBeenCalledOnce());
  let writer = first;
  if (recovery === 'online') window.dispatchEvent(new Event('online'));
  if (recovery === 'reload') {
    first.unmount();
    writer = mount('/board', { store: { put, open } });
  }
  await waitFor(() => expect(rows.get(addressStateId(href))).toBe(href));
  writer.unmount();
  const second = mount(short(href), { userId: 'second-browser', store: { put, open } });
  await waitFor(() => expect(second.frame().url).toBe(href));
  expect(open).toHaveBeenCalledOnce();
});

// Fake time: the retry waits a 1 s backoff, which real-time polling turns into a load-dependent wait.
it('retries a failed outbox put after its backoff and lets another browser open it', async () => {
  vi.useFakeTimers();
  try {
    const rows = new Map<string, string>();
    const put = vi.fn<AddressStateStore['put']>(async logical => {
      rows.set(addressStateId(logical), logical);
      return stored(logical);
    }).mockRejectedValueOnce(new Error('offline'));
    const open = vi.fn<AddressStateStore['open']>(async id => {
      const logical = rows.get(id);
      return logical ? opened(logical) : unavailable;
    });
    const first = mount(href, { store: { put, open } });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(put).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(put).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(put).toHaveBeenCalledTimes(2);
    expect(rows.get(addressStateId(href))).toBe(href);
    first.unmount();
    const second = mount(short(href), { userId: 'second-browser', store: { put, open } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(second.frame().url).toBe(href);
    expect(open).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('only releases the copy address after the put acknowledgement', async () => {
  let ack!: (value: ReturnType<typeof stored>) => void;
  const put = vi.fn<AddressStateStore['put']>(() => new Promise(resolve => { ack = resolve; }));
  const { frame } = mount(href, { store: { put } });
  const ready = vi.fn();
  const address = frame().ensureAddressStored?.();
  void address?.then(ready);
  await waitFor(() => expect(put).toHaveBeenCalledOnce());
  expect(ready).not.toHaveBeenCalled();
  ack(stored(href));
  await expect(address).resolves.toContain(short(href));
  expect(ready).toHaveBeenCalledOnce();
});

it('refuses a payload for a different visible menu path', async () => {
  const raw = short(href, '/mars/other');
  const { frame, state, replace } = mount(raw, { store: { open: async () => opened(href) } });
  await waitFor(() => expect(state()).toEqual({ kind: 'unavailable', fallbackHref: '/mars/other' }));
  expect(frame().route).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  expect(visible()).toBe(raw);
});

it('replaces a legacy bookmark in the same entry and preserves its fragment', () => {
  const length = history.length;
  const { frame } = mount(href + '#chart');
  expect(frame().url).toBe(href);
  expect(visible()).toBe(short(href));
  expect(history.length).toBe(length);
  expect(window.location.hash).toBe('#chart');
});

it.each(['/board?v=1&sheet=one', '/share/AAAAAAAAAAAAAAAA?v=1'])('preserves the platform address %s in state mode', async url => {
  const length = history.length;
  const { store } = mount(url + '#section');
  expect(visible()).toBe(url);
  expect(history.length).toBe(length);
  expect(window.location.hash).toBe('#section');
  expect(window.history.state?.apAddr).toBeUndefined();
  expect(store.put).not.toHaveBeenCalled();
});

it('preserves the history index so Back can be blocked', async () => {
  const { frame, leave } = mount(href, { dirty: true });
  act(() => { frame().navigate('/mars/other?v=1'); });
  const address = visible();
  expect(address).toBe(short('/mars/other?v=1'));
  expect(window.history.state.apIdx).toBe(1);
  history.back();
  await waitFor(() => expect(leave()).not.toBeNull());
  await waitFor(() => expect(visible()).toBe(address));
  expect(frame().route?.menu.id).toBe('other');
});

it('sends five pushes and the last of three consecutive replaces', async () => {
  const { frame, store } = mount(path + '?v=1');
  await waitFor(() => expect(store.put).toHaveBeenCalledOnce());
  act(() => {
    for (const tag of ['a', 'b', 'c', 'd', 'e']) frame().setPage({ tag });
    for (const tag of ['f', 'g', 'h']) frame().setPage({ tag }, { replace: true });
  });
  await waitFor(() => expect(store.put).toHaveBeenCalledTimes(7));
  expect(vi.mocked(store.put).mock.calls.slice(1).map(([logical]) => new URLSearchParams(logical.split('?')[1]).get('tag')))
    .toEqual(['a', 'b', 'c', 'd', 'e', 'h']);
});

it.each(['pushState', 'replaceState'] as const)('keeps the pending short address when the browser ignores %s', async (method) => {
  const { frame, store } = mount(path + '?v=1');
  await waitFor(() => expect(store.put).toHaveBeenCalledOnce());
  const accepted = path + '?v=1&tag=accepted';
  const ignored = path + '?v=1&tag=ignored';
  const cache = createAddressStateCache(frame().location.absoluteUrl('/'), session.user.id);
  const onWritten = vi.fn();
  act(() => { frame().setPage({ tag: 'accepted' }, { replace: true }); });
  const skip = vi.spyOn(window.history, method).mockImplementation(() => {});
  try {
    act(() => { frame().setPage({ tag: 'ignored' }, { replace: method === 'replaceState', onWritten }); });
  } finally {
    skip.mockRestore();
  }
  expect({
    address: visible(),
    pending: cache.get(addressStateId(accepted))?.pending,
    ignored: cache.get(addressStateId(ignored)),
  }).toEqual({ address: short(accepted), pending: true, ignored: undefined });
  expect(onWritten).not.toHaveBeenCalled();
  await waitFor(() => expect(store.put).toHaveBeenCalledTimes(2));
  expect(vi.mocked(store.put).mock.calls.map(([logical]) => logical)).toEqual([path + '?v=1', accepted]);
});

it('keeps the departure\'s own address when the browser numbers it but ignores the push', async () => {
  const start = path + '?v=1&tag=start';
  const ignoredStart = vi.spyOn(window.history, 'replaceState');
  window.history.replaceState(null, '', start);
  ignoredStart.mockImplementation(() => {});
  const { frame, store } = mount(start);
  ignoredStart.mockRestore();
  expect([visible(), window.history.state]).toEqual([start, null]);
  vi.mocked(store.put).mockClear();
  const onWritten = vi.fn();
  const skip = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
  act(() => { frame().setPage({ tag: 'ignored' }, { onWritten }); });
  skip.mockRestore();
  expect(window.history.state).not.toBeNull(); // The numbering landed.
  expect([visible(), frame().pageParams('tag')]).toEqual([start, ['start']]);
  expect(createAddressStateCache(frame().location.absoluteUrl('/'), session.user.id).get(addressStateId(start))?.pending ?? false).toBe(false);
  expect(onWritten).not.toHaveBeenCalled();

  const next = path + '?v=1&tag=next';
  act(() => { frame().setPage({ tag: 'next' }, { onWritten }); });
  expect([visible(), frame().pageParams('tag')]).toEqual([short(next), ['next']]);
  expect(onWritten).toHaveBeenCalledOnce();
  await waitFor(() => expect(vi.mocked(store.put).mock.calls.map(([logical]) => logical)).toEqual([next]));
});

it('copies the short address of a long one that the browser kept, also after Back from the settings window', async () => {
  const start = path + '?v=1&tag=start';
  window.history.replaceState(null, '', start);
  const ignored = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
  const { frame, store } = mount(start);
  ignored.mockRestore();
  expect(visible()).toBe(start);
  await expect(frame().ensureAddressStored!()).resolves.toBe(window.location.origin + short(start));
  expect(vi.mocked(store.put).mock.calls.map(([logical]) => logical)).toEqual([start]);

  act(() => { frame().setSettingsOpen(true); });
  expect(frame().settingsOpen).toBe(true);
  await act(async () => { window.history.back(); await waitFor(() => expect(frame().settingsOpen).toBe(false)); });
  expect(frame().pageParams('tag')).toEqual(['start']);
  await expect(frame().ensureAddressStored!()).resolves.toBe(window.location.origin + short(start));
});

it('reduces a 12-equipment logical address to a fixed-size visible address', () => {
  const ids = Array.from({ length: 12 }, (_, index) => 'eq-' + String(index).padStart(32, '0'));
  const logical = '/mars/hw-time?v=1' + ids.map(id => '&equipmentId=' + id).join('');
  const { location } = createAddressStateLocation({
    location: createBrowserLocation(), userId: 'measurement', canStore: () => true, samePath: (a, b) => a === b,
    isCurrent: () => true, store: { put: async value => stored(value), open: async () => unavailable },
  });
  location.replace(logical);
  expect(logical.length).toBe(593);
  expect(visible()).toHaveLength(32);
});

it.each(['s', 'loginAttempt'])('rejects %s in the public page writer before history changes', key => {
  const { frame } = mount(href);
  const length = history.length;
  expect(() => frame().setPage({ [key]: 'reserved' })).toThrow(`${key} is a reserved platform key`);
  expect(visible()).toBe(short(href));
  expect(history.length).toBe(length);
});

it('adopts a cold open after another tab fills the cache for the same entry', async () => {
  let answer!: (value: ReturnType<typeof opened>) => void;
  const open = vi.fn<AddressStateStore['open']>(() => new Promise(resolve => { answer = resolve; }));
  const raw = short(href);
  const { frame, state } = mount(raw + '#chart', { store: { open } });
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  const tab = createAddressStateLocation({
    location: independentLocation(), userId: session.user.id,
    canStore: () => true, samePath: (a, b) => a === b, isCurrent: () => true,
    store: { put: async logical => stored(logical), open: async () => unavailable },
  });
  tab.location.replace(href);
  expect(frame().route).toBeNull();
  expect(window.history.state).toBeNull();
  await act(async () => answer(opened(href)));
  expect(frame().url).toBe(href);
  expect(frame().route?.menu.id).toBe(menu.id);
  expect(state().kind).toBe('done');
  expect(window.history.state.apAddr).toEqual({ v: 1, href });
  expect(window.location.hash).toBe('#chart');
});

it('holds stalled transport slots across retries and gives copy its own deadline', async () => {
  vi.useFakeTimers();
  let outstanding = 0;
  let peak = 0;
  const put = vi.fn<AddressStateStore['put']>(async logical => {
    if (logical.endsWith('&tag=1')) throw new Error('offline');
    outstanding++;
    peak = Math.max(peak, outstanding);
    return new Promise(() => {}); // Deliberately ignores abort.
  });
  const { location, start, ensureAddressStored } = createAddressStateLocation({
    location: independentLocation(), userId: 'stalled',
    canStore: () => true, samePath: (a, b) => a === b, isCurrent: () => true,
    store: { put, open: async () => unavailable },
  });
  const stop = start();
  try {
    const write = (index: number) => location.push(path + '?v=1&tag=' + index);
    write(0);
    await vi.advanceTimersByTimeAsync(1);
    write(1);
    await vi.advanceTimersByTimeAsync(1);
    for (let index = 2; index < 520; index++) write(index);
    await vi.advanceTimersByTimeAsync(1);
    expect(localStorage.length).toBe(500);
    expect(put.mock.calls).toHaveLength(5);
    const stalled = put.mock.calls[0]?.[1]?.signal;
    expect(stalled?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(stalled?.aborted).toBe(true);
    for (const index of [1, 520, 521]) {
      write(index);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10_001);
    }
    expect(peak).toBe(4);

    location.replace(href);
    const finished = vi.fn();
    const copy = ensureAddressStored();
    void copy.then(finished, finished);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledOnce();
    await expect(copy).rejects.toThrow('Address state copy timed out');
    expect(peak).toBe(4);
    expect(put).toHaveBeenCalledTimes(5);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('starts queued puts when aborted transports settle', async () => {
  vi.useFakeTimers();
  let outstanding = 0;
  const put = vi.fn<AddressStateStore['put']>((logical, options) => {
    if (logical === href) return Promise.resolve(stored(logical));
    outstanding++;
    return new Promise((_, reject) => {
      const signal = options?.signal;
      signal?.addEventListener('abort', () => {
        outstanding--;
        reject(signal.reason);
      }, { once: true });
    });
  });
  const { location, start, ensureAddressStored } = createAddressStateLocation({
    location: independentLocation(), userId: 'cancels',
    canStore: () => true, samePath: (a, b) => a === b, isCurrent: () => true,
    store: { put, open: async () => unavailable },
  });
  const stop = start();
  try {
    for (let index = 0; index < 4; index++) location.push(path + '?v=1&tag=' + index);
    await vi.advanceTimersByTimeAsync(1);
    expect(outstanding).toBe(4);
    location.replace(href);
    const copy = ensureAddressStored();
    void copy.catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(outstanding).toBe(0);
    expect(put).toHaveBeenCalledTimes(5);
    await expect(copy).resolves.toContain(short(href));
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('keeps outstanding transport slots when a location is replaced with the same store', async () => {
  vi.useFakeTimers();
  let settleTransport!: (value: ReturnType<typeof stored>) => void;
  const transport = new Promise<ReturnType<typeof stored>>(resolve => { settleTransport = resolve; });
  const put = vi.fn<AddressStateStore['put']>()
    .mockReturnValueOnce(transport)
    .mockImplementation(() => new Promise(() => {}));
  const store = { put, open: async () => unavailable };
  const makeLocation = (userId: string) => createAddressStateLocation({
    location: independentLocation(), userId,
    canStore: () => true, samePath: (a, b) => a === b, isCurrent: () => true,
    store,
  });
  const first = makeLocation('first');
  const stopFirst = first.start();
  const second = makeLocation('second');
  try {
    for (let index = 0; index < 4; index++) first.location.push(path + '?v=1&tag=' + index);
    await vi.advanceTimersByTimeAsync(1);
    expect(put).toHaveBeenCalledTimes(4);
    stopFirst();
    const stopSecond = second.start();
    try {
      second.location.push(href);
      await vi.advanceTimersByTimeAsync(1);
      expect(put).toHaveBeenCalledTimes(4);
      settleTransport(stored(path + '?v=1&tag=0'));
      await vi.advanceTimersByTimeAsync(1);
      expect(put).toHaveBeenCalledTimes(5);
      expect(put.mock.lastCall?.[0]).toBe(href);
    } finally {
      stopSecond();
    }
  } finally {
    stopFirst();
    vi.useRealTimers();
  }
});

// Small injected limits: eviction is the same rule at 3 rows, and filling the real 500-row cache is quadratic CPU work under load.
it('drops backoff when a failed address is evicted and then queued again', async () => {
  vi.useFakeTimers();
  const put = vi.fn<AddressStateStore['put']>(async logical => stored(logical))
    .mockRejectedValueOnce(new Error('offline'));
  const { location, start } = createAddressStateLocation({
    location: independentLocation(), userId: 'eviction',
    canStore: () => true, samePath: (a, b) => a === b, isCurrent: () => true,
    store: { put, open: async () => unavailable }, cacheLimits: { entries: 3, bytes: ADDRESS_CACHE_LIMITS.bytes },
  });
  const stop = start();
  try {
    location.push(href);
    await vi.advanceTimersByTimeAsync(1);
    for (let index = 0; index < 3; index++) location.push(path + '?v=1&tag=' + index);
    location.push(href);
    await vi.advanceTimersByTimeAsync(750);
    expect(put.mock.calls.filter(([logical]) => logical === href)).toHaveLength(2);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('keeps the decided cache limits of 500 rows and 1 MiB', () => {
  expect(ADDRESS_CACHE_LIMITS).toEqual({ entries: 500, bytes: 1024 * 1024 });
});

it('shortens an implicit v1 bookmark after validation, preserving pair order and fragment', () => {
  const query = 'tag=second&filter=private&tag=first';
  const logical = path + '?v=1&' + query;
  const length = history.length;
  const { frame } = mount(path + '?' + query + '#chart');
  expect(frame().pageParams('tag')).toEqual(['second', 'first']);
  expect(frame().url).toBe(logical);
  expect(visible()).toBe(short(logical));
  expect(history.length).toBe(length);
  expect(window.location.hash).toBe('#chart');
});

it('leaves an invalid implicit v1 bookmark unchanged', () => {
  const invalid = path + '?filter=one&filter=two';
  const { frame, store } = mount(invalid + '#chart');
  expect(frame().contractError?.code).toBe('duplicate_page_key');
  expect(visible()).toBe(invalid);
  expect(window.location.hash).toBe('#chart');
  expect(store.put).not.toHaveBeenCalled();
});

it('leaves an oversized applied address in v1 and returns it for address copy', async () => {
  const { frame, store } = mount(path);
  const ids = Array.from({ length: 1200 }, (_, index) => 'eq-' + String(index).padStart(50, '0'));
  act(() => frame().setGlobal({ selection: ids }));
  const logical = frame().url;
  expect(frame().contractError).toBeNull();
  expect(frame().global.selection).toEqual(ids);
  expect(new TextEncoder().encode(logical).length).toBeGreaterThan(64 * 1024);
  expect(visible()).toBe(logical);
  expect(new URLSearchParams(window.location.search).has('s')).toBe(false);
  await expect(frame().ensureAddressStored?.()).resolves.toBe(window.location.origin + logical);
  expect(store.put).not.toHaveBeenCalled();
});

it.each(['accepted', 'rejected'] as const)('uses the %s renewal outcome for copy near expiry', async outcome => {
  vi.useFakeTimers();
  let expiresAt = 0;
  const put = vi.fn<AddressStateStore['put']>(async logical => {
    expiresAt = Date.now() + ADDRESS_STATE_TTL_MS;
    return stored(logical);
  });
  const otherBrowserOpen: AddressStateStore['open'] = async id =>
    id === addressStateId(href) && Date.now() < expiresAt ? opened(href) : unavailable;
  try {
    const { frame } = mount(href, { store: { put } });
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(put).toHaveBeenCalledOnce();
    const originalExpiry = expiresAt;
    type PutResult = Awaited<ReturnType<AddressStateStore['put']>>;
    let finishRenewal!: (result: PutResult) => void;
    put.mockImplementationOnce(() => new Promise<PutResult>(resolve => { finishRenewal = resolve; }).then(result => {
      if (result.ok) expiresAt = Date.now() + ADDRESS_STATE_TTL_MS;
      return result;
    }));
    act(() => { frame().navigate('/mars/other'); });
    vi.setSystemTime(originalExpiry - 1000);
    act(() => { frame().navigate(href); });
    expect(visible()).toBe(short(href));
    // Cover both starting a queued renewal and joining one the outbox already started.
    if (outcome === 'rejected') await act(async () => vi.advanceTimersByTimeAsync(100));
    const finished = vi.fn();
    const copy = frame().ensureAddressStored?.();
    void copy?.then(finished, finished);
    await act(async () => {});
    expect(finished).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(2);
    if (outcome === 'rejected') {
      finishRenewal({ ok: false, reason: 'conflict' });
      await expect(copy).rejects.toThrow('Address state was not stored');
      expect(put).toHaveBeenCalledTimes(2);
      return;
    }
    finishRenewal(stored(href));
    await expect(copy).resolves.toContain(short(href));
    vi.setSystemTime(originalExpiry);
    expect(await otherBrowserOpen(addressStateId(href))).toEqual(opened(href));
    const entryState = window.history.state;
    act(() => {
      window.history.replaceState(null, '', '/mars/other');
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.history.replaceState(entryState, '', short(href));
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(frame().url).toBe(href);
    expect(put).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['unchanged', 'moved'] as const)('checks the %s fragment across copy acknowledgement', async fragment => {
  let ack!: () => void;
  const put = vi.fn<AddressStateStore['put']>(logical => new Promise(resolve => { ack = () => resolve(stored(logical)); }));
  const { frame } = mount(href + '#chart', { store: { put } });
  expect(window.location.href).toBe(window.location.origin + short(href) + '#chart');

  const copying = frame().ensureAddressStored!();
  const result = fragment === 'unchanged'
    ? expect(copying).resolves.toBe(window.location.origin + short(href) + '#chart')
    : expect(copying).rejects.toThrow('Address changed while storing');
  await waitFor(() => expect(put).toHaveBeenCalledWith(href, expect.objectContaining({ id: addressStateId(href) })));
  if (fragment === 'moved') window.location.hash = '#table';
  ack();
  await result;
});
