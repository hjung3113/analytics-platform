import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type JsonValue, type PlatformAdapter, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { useColumnPreferences } from '../useColumnPreferences';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), path: '/',
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext,
    features: { export: false, annotate: false, compare: false, savedView: false },
    pageType: 'analysis', query: { mode: 'live' as const }, pageKeys: [],
  }],
});

const ok = (values: Record<string, JsonValue>) => ({
  outcome: 'ok' as const,
  data: { values, importedAt: '2026-10-29T00:00:00Z' },
  assessments: [],
  trust: null,
  correlationId: 'c',
});
const sessionOf = (id: string): Session =>
  testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } });
const hashKey = async (raw: string) =>
  `columns:h1_${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)))].map(b => b.toString(16).padStart(2, '0')).join('')}`;

const storedGroups = { basis: 'B1', items: [{ id: 'G1', label: 'Saved Group', members: ['a', 'b'] }] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

function fixture(seedByUser: Record<string, Record<string, JsonValue>>) {
  const accounts: Record<string, Record<string, JsonValue>> = Object.fromEntries(
    Object.entries(seedByUser).map(([id, values]) => [id, { ...values }]),
  );
  const patches: { actor: string; set: Record<string, JsonValue> }[] = [];
  let current = sessionOf('user-a');
  const listeners = new Set<() => void>();
  const pendingReads = new Map<string, ReturnType<typeof deferred<void>>>();

  const holdRead = (userId: string) => {
    const gate = deferred<void>();
    pendingReads.set(userId, gate);
    return () => { gate.resolve(); pendingReads.delete(userId); };
  };

  const adapter: PlatformAdapter = testAdapter({
    session: () => current,
    subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    readPreferences: async () => {
      const actor = current.user.id;
      const gate = pendingReads.get(actor);
      if (gate) await gate.promise;
      return ok(accounts[actor] ?? {});
    },
    patchPreferences: async patch => {
      const actor = current.user.id;
      const set = patch.set ?? {};
      patches.push({ actor, set });
      accounts[actor] = { ...(accounts[actor] ?? {}), ...set };
      return ok(accounts[actor]!);
    },
  });

  return {
    adapter,
    accounts,
    patches,
    holdRead,
    switchTo: (id: string) => { current = sessionOf(id); listeners.forEach(l => l()); },
  };
}

let api: ReturnType<typeof useColumnPreferences>;
function Table({ k }: { k: string }) {
  api = useColumnPreferences(k);
  return null;
}

const tree = (f: ReturnType<typeof fixture>, k: string, show = true) => (
  <I18nProvider>
    <PlatformProvider serverPreferences registry={registry} adapter={f.adapter}>
      {show ? <Table k={k} /> : null}
    </PlatformProvider>
  </I18nProvider>
);

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('personal column write before the first read', () => {
  it('preserves stored groups on the server when width changes before the first read', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(tree(f, 't1'));

    act(() => { api.onColumnSizingChange({ a: 220 }); });
    // Flush the debounced width edit before the read finishes.
    await act(async () => { await new Promise(r => setTimeout(r, 350)); });
    expect(f.patches).toHaveLength(0);

    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));

    const written = f.patches[0]!.set[key] as { sizing: Record<string, number>; groups?: unknown };
    expect(written.sizing).toEqual({ a: 220 });
    expect(written.groups).toEqual(storedGroups);
    await waitFor(() => expect(api.preferences.groups).toEqual(storedGroups));
  });

  it('composes consecutive non-group edits before the first read and keeps stored groups', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(tree(f, 't1'));

    act(() => { api.onColumnSizingChange({ a: 180 }); });
    act(() => { api.onColumnVisibilityChange({ b: false }); });
    act(() => { api.onColumnOrderChange(['b', 'a']); });
    act(() => { api.onColumnPinningChange(false)({ left: ['a'], right: [] }); });

    await act(async () => { release(); });
    await waitFor(() => expect(f.patches.length).toBeGreaterThanOrEqual(1));

    const final = f.accounts['user-a']![key] as {
      sizing: Record<string, number>;
      visibility: Record<string, boolean>;
      order: string[];
      pinning: { left: string[]; right: string[] };
      groups?: unknown;
    };
    expect(final).toEqual({
      sizing: { a: 180 },
      visibility: { b: false },
      order: ['b', 'a'],
      pinning: { left: ['a'], right: [] },
      groups: storedGroups,
    });
  });

  it.each(['unmount', 'pagehide'] as const)('keeps a waiting pre-read edit across %s and merges stored groups', async edge => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    const view = render(tree(f, 't1'));

    act(() => { api.onColumnSizingChange({ a: 240 }); });
    if (edge === 'unmount') view.rerender(tree(f, 't1', false));
    else act(() => { window.dispatchEvent(new Event('pagehide')); });

    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));

    const written = f.patches[0]!.set[key] as { sizing: Record<string, number>; groups?: unknown };
    expect(written.sizing).toEqual({ a: 240 });
    expect(written.groups).toEqual(storedGroups);
  });

  it('never leaks a waiting pre-read edit to another user or another table key', async () => {
    const keyA = await hashKey('tA');
    const keyB = await hashKey('tB');
    const f = fixture({
      'user-a': {
        [keyA]: { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
        [keyB]: { sizing: { x: 90 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
      'user-b': {},
    });
    const releaseA = f.holdRead('user-a');
    const view = render(tree(f, 'tA'));

    act(() => { api.onColumnSizingChange({ a: 210 }); });
    // Switch table key before read finishes.
    view.rerender(tree(f, 'tB'));
    // Switch account before user-a's read finishes.
    act(() => { f.switchTo('user-b'); });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(f.accounts['user-b']).toEqual({});

    // Release user-a and switch back: user-a's tA edit lands on user-a's tA with storedGroups, tB untouched.
    await act(async () => { releaseA(); f.switchTo('user-a'); });
    await waitFor(() => expect(f.patches.some(p => p.actor === 'user-a' && keyA in p.set)).toBe(true));

    expect(f.accounts['user-b']).toEqual({});
    expect(f.accounts['user-a']![keyA]).toMatchObject({ sizing: { a: 210 }, groups: storedGroups });
    expect(f.accounts['user-a']![keyB]).toEqual({ sizing: { x: 90 }, visibility: {}, pinning: { left: [], right: [] }, order: [] });
  });

  it('keeps the present meaning of a group edit or reset made before the first read', async () => {
    const key = await hashKey('t1');
    const newGroups = { basis: 'B1', items: [{ id: 'G2', label: 'New Group', members: ['a'] }] };
    const f = fixture({
      'user-a': {
        [key]: { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    const view = render(tree(f, 't1'));

    // Width change followed by group edit before read -> group edit replaces storedGroups.
    act(() => { api.onColumnSizingChange({ a: 190 }); });
    act(() => { api.onColumnGroupsChange(() => ({ groups: newGroups, order: ['a'] }), 'now'); });

    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));
    expect(f.accounts['user-a']![key]).toMatchObject({ sizing: { a: 190 }, order: ['a'], groups: newGroups });
    view.unmount();

    // Reset before read clears storedGroups.
    const f2 = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release2 = f2.holdRead('user-a');
    render(tree(f2, 't1'));
    act(() => { api.onColumnSizingChange({ a: 190 }); });
    act(() => { api.resetPreferences(); });
    await act(async () => { release2(); });
    await waitFor(() => expect(f2.patches).toHaveLength(1));
    expect(f2.accounts['user-a']![key]).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] });
  });

  it('C3: reconciles stored order, pinning and groups into mounted slot after a flushed pre-read width edit so a later visibility edit preserves them', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: {
          sizing: { b: 100 },
          visibility: { d: false },
          pinning: { left: ['c'], right: [] },
          order: ['c', 'b', 'a', 'd'],
          groups: storedGroups,
        },
      },
    });
    const release = f.holdRead('user-a');
    render(tree(f, 't1'));

    // Resize column before read and let the debounce leave before the read finishes.
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 220 })); });
    await act(async () => { await new Promise(r => setTimeout(r, 350)); });
    expect(f.patches).toHaveLength(0);

    // Read arrives -> first patch merges width with stored settings, and mounted slot reconciles the whole value.
    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));
    await waitFor(() => expect(api.groupsReady).toBe(true));

    expect(api.preferences).toEqual({
      sizing: { b: 100, a: 220 },
      visibility: { d: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'b', 'a', 'd'],
      groups: storedGroups,
    });

    // Later whole write (visibility toggle) must start from the complete value and preserve order, pinning and groups.
    act(() => { api.onColumnVisibilityChange(prev => ({ ...prev, b: false })); });
    await waitFor(() => expect(f.patches).toHaveLength(2));

    const expected = {
      sizing: { b: 100, a: 220 },
      visibility: { d: false, b: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'b', 'a', 'd'],
      groups: storedGroups,
    };
    expect(api.preferences).toEqual(expected);
    expect(f.accounts['user-a']![key]).toEqual(expected);
  });

  it('C3: a still-pending debounced pre-read write does not bring back the partial value as the base of a post-read edit', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: {
          sizing: { b: 100 },
          visibility: {},
          pinning: { left: ['c'], right: [] },
          order: ['c', 'b', 'a'],
          groups: storedGroups,
        },
      },
    });
    const release = f.holdRead('user-a');
    render(tree(f, 't1'));

    // Resize before read, do NOT wait 300ms — release read while debounce is still pending.
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 230 })); });
    await act(async () => { release(); });
    await waitFor(() => expect(api.groupsReady).toBe(true));

    // Toggle visibility immediately while the width debounce is still pending.
    act(() => { api.onColumnVisibilityChange(prev => ({ ...prev, b: false })); });
    await waitFor(() => expect(f.patches.length).toBeGreaterThanOrEqual(1));

    const expected = {
      sizing: { b: 100, a: 230 },
      visibility: { b: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'b', 'a'],
      groups: storedGroups,
    };
    expect(api.preferences).toEqual(expected);
    expect(f.accounts['user-a']![key]).toEqual(expected);
  });

  it('C3: a pre-read group edit in state P replaces groups (and gathered order) without erasing stored width, visibility or pins', async () => {
    const key = await hashKey('t1');
    const newGroups = { basis: 'B1', items: [{ id: 'G2', label: 'New', members: ['a', 'b'] }] };
    const f = fixture({
      'user-a': {
        [key]: {
          sizing: { b: 140 },
          visibility: { d: false },
          pinning: { left: ['c'], right: [] },
          order: ['c', 'a', 'b', 'd'],
          groups: storedGroups,
        },
      },
    });
    const release = f.holdRead('user-a');
    render(tree(f, 't1'));

    act(() => { api.onColumnGroupsChange(() => ({ groups: newGroups }), 'now'); });
    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));
    await waitFor(() => expect(api.groupsReady).toBe(true));

    const expected = {
      sizing: { b: 140 },
      visibility: { d: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'a', 'b', 'd'],
      groups: newGroups,
    };
    expect(api.preferences).toEqual(expected);
    expect(f.accounts['user-a']![key]).toEqual(expected);
  });
});
