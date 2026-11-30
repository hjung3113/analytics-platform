import { readFileSync } from 'node:fs';
import { URL as FileURL } from 'node:url';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { addressStateId, carrySetId, groupId, type AddressStateStore } from '@ap/contracts';
import { createAddressStateLocation } from '../../context/address-state-location';
import { createBrowserLocation } from '../../context/location';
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
const opened = (logical: string) => ({ ok: true, value: { menuId: menu.id, href: logical } } as const);
const stored = (logical: string) => ({ ok: true, value: { id: addressStateId(logical) } } as const);
const session = testSession(['platform:view']);

function mount(startAt: string, options: { store?: Partial<AddressStateStore>; dirty?: boolean; userId?: string } = {}) {
  window.history.replaceState(null, '', startAt);
  const location = createBrowserLocation();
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
  const rendered = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} location={location} addressMode="state" addressStates={store}>
    <Probe />
  </PlatformProvider></I18nProvider>);
  return { ...rendered, frame: () => frame, state: () => state, leave: () => leave, menuQuery, replace, store };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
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

it('resolves a browser-created popstate entry with null state through the local tier', () => {
  const { frame, store } = mount(href);
  act(() => { frame().navigate('/mars/other'); });
  window.history.replaceState(null, '', short(href) + '#browser-fragment');
  act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  expect(frame().url).toBe(href);
  expect(store.open).not.toHaveBeenCalled();
});

it.each(['online', 'reload', 'backoff'] as const)('retries a failed outbox put via %s and lets another browser open it', async recovery => {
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
  await waitFor(() => expect(rows.get(addressStateId(href))).toBe(href), { timeout: 2000 });
  writer.unmount();
  const second = mount(short(href), { userId: 'second-browser', store: { put, open } });
  await waitFor(() => expect(second.frame().url).toBe(href));
  expect(open).toHaveBeenCalledOnce();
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

it.each([
  ['pageKeys', { ...menu, pageKeys: ['s'] }],
  ['hiddenPageKeys', { ...menu, hiddenPageKeys: ['s'] }],
  ['navViews', { ...menu, navViews: [{ id: 'example', label: menu.label, page: { s: 'abc' } }] }],
] as const)('reserves s in %s', (_kind, entry) => {
  expect(() => createRegistry({ ...declarations, menus: [entry, other] })).toThrow(/"s" is reserved/);
});

it('reserves s in carry sets', () => {
  expect(() => createRegistry({ ...declarations, carrySets: [{ id: carrySetId('example'), pageKeys: ['s'] }] })).toThrow(/"s" is reserved/);
});
