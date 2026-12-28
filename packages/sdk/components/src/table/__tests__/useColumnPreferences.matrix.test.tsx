import { createHash } from 'node:crypto';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, Suspense, startTransition, useLayoutEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type JsonValue, type PlatformAdapter, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePreferenceController, type PreferenceController } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelPreviewContext } from '../../workspace/panelPreview';
import { applyEdit, diffPreferences, useColumnPreferences, type Preferences } from '../useColumnPreferences';
import { createColumnGroup, renameColumnGroup, setColumnGroupMembers, setColumnGroupWidth, ungroupColumns } from '../columnGroupEdits';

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
let activeController: PreferenceController | null = null;

type CommitSnapshot = { preferences: ReturnType<typeof useColumnPreferences>['preferences']; groupsReady: boolean };

function Probe({ k, left, onCommit }: { k: string; left?: readonly string[]; onCommit?: (c: CommitSnapshot) => void }) {
  api = useColumnPreferences(k, left);
  activeController = usePreferenceController();
  useLayoutEffect(() => {
    onCommit?.({ preferences: api.preferences, groupsReady: api.groupsReady });
  });
  return null;
}

function wrap(
  f: ReturnType<typeof fixture>,
  node: ReactNode,
  options: { preview?: boolean; strict?: boolean } = {},
) {
  let content = node;
  if (options.preview) {
    content = <PanelPreviewContext.Provider value={true}>{content}</PanelPreviewContext.Provider>;
  }
  const inner = (
    <I18nProvider>
      <PlatformProvider serverPreferences registry={registry} adapter={f.adapter}>
        {content}
      </PlatformProvider>
    </I18nProvider>
  );
  return options.strict ? <StrictMode>{inner}</StrictMode> : inner;
}

const flushMicrotasks = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  // WebCrypto answers from a thread that fake timers do not wait for; the same hash at once keeps the timing tests stable.
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_name, data) => new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer);
  activeController = null;
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useColumnPreferences state × event matrix', () => {
  it('S1-E1: group width (later) before the first read is shown at once, produces one patch, and is due in 300 ms', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b', 'a', 'd'], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const resized = { basis: 'B1', items: [{ id: 'G1', label: 'Saved Group', members: ['a', 'b'], width: 180 }] };
    // The controller holds a write until the read is in, so the time is read where the hook hands it over.
    const handed = vi.spyOn(activeController!, 'updateTable');
    act(() => { api.onColumnGroupsChange(() => ({ groups: resized }), 'later'); });
    expect(api.preferences.groups).toEqual(resized);

    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(handed).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(handed).toHaveBeenCalledTimes(1);
    expect(f.patches).toHaveLength(0);

    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set[key]).toEqual({
      sizing: { b: 100 },
      visibility: { d: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'b', 'a', 'd'],
      groups: resized,
    });
  });

  it.each([false, true])('S3-E1: a second width edit while a write waits builds on top of it and resets the 300 ms deadline (read first: %s)', async readFirst => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));
    if (readFirst) {
      await act(async () => {
        release();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(api.groupsReady).toBe(true);
    }

    const handed = vi.spyOn(activeController!, 'updateTable');
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 180 })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, c: 240 })); });
    expect(api.preferences.sizing).toMatchObject({ a: 180, c: 240 });

    // Old 300 ms mark (200 + 100) must not flush; new deadline is 300 ms from the second gesture.
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(handed).not.toHaveBeenCalled();
    expect(f.patches).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(handed).toHaveBeenCalledTimes(1);
    if (!readFirst) {
      await act(async () => {
        release();
        await vi.advanceTimersByTimeAsync(0);
      });
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    }
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set[key]).toMatchObject({ sizing: { a: 180, b: 100, c: 240 }, groups: storedGroups });
  });

  it('S4-E1 / S4-E5 / S4-E8: a delayed handler kept from the old owner edits and writes only the old owner once', async () => {
    const keyA = await hashKey('tA');
    const keyB = await hashKey('tB');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [keyA]: { sizing: { a: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
        [keyB]: { sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const view = render(wrap(f, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.groupsReady).toBe(true);

    const oldResize = api.onColumnSizingChange;
    view.rerender(wrap(f, <Probe k="tB" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.preferences.sizing).toEqual({ b: 200 });

    act(() => { oldResize(prev => ({ ...prev, a: 260 })); });
    expect(api.preferences.sizing).toEqual({ b: 200 });
    expect(f.patches).toHaveLength(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set).toHaveProperty(keyA);
    expect(f.patches[0]!.set).not.toHaveProperty(keyB);
    expect(f.accounts['user-a']![keyA]).toMatchObject({ sizing: { a: 260 } });
    expect(f.accounts['user-a']![keyB]).toMatchObject({ sizing: { b: 200 } });
  });

  it('S3-E2: a now edit while a later write waits sends one write with both and clears the timer', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    render(wrap(f, <Probe k="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.groupsReady).toBe(true);

    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 210 })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(f.patches).toHaveLength(0);

    act(() => { api.onColumnVisibilityChange({ d: false }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set[key]).toEqual({
      sizing: { b: 100, a: 210 },
      visibility: { d: false },
      pinning: { left: [], right: [] },
      order: [],
      groups: storedGroups,
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(f.patches).toHaveLength(1);
  });

  it('S4-E2 / S4-E3: now and reset handlers kept from the old owner write only to the old owner', async () => {
    const keyA = await hashKey('tA');
    const keyB = await hashKey('tB');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [keyA]: { sizing: { a: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
        [keyB]: { sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const view = render(wrap(f, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const oldVisibility = api.onColumnVisibilityChange;
    const oldReset = api.resetPreferences;

    view.rerender(wrap(f, <Probe k="tB" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    act(() => { oldVisibility({ a: false }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(f.patches).toHaveLength(1);
    expect(f.accounts['user-a']![keyA]).toMatchObject({ visibility: { a: false } });
    expect(f.accounts['user-a']![keyB]).toEqual({ sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] });
    expect(api.preferences.sizing).toEqual({ b: 200 });

    act(() => { oldReset({ keepGroups: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(f.patches).toHaveLength(2);
    expect(f.accounts['user-a']![keyA]).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups });
    expect(f.accounts['user-a']![keyB]).toEqual({ sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] });
  });

  it.each([false, true])('S1-E3: reset before the first read keeps stored groups only when keepGroups=%s', async keepGroups => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 140 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b'], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));

    act(() => { api.resetPreferences({ keepGroups }); });
    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));
    await waitFor(() => expect(api.groupsReady).toBe(true));

    const expected = keepGroups
      ? { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups }
      : { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] };
    expect(f.accounts['user-a']![key]).toEqual(expected);
    expect(api.preferences).toEqual(expected);
  });

  it.each([false, true])('S2-E3: reset after the read restores defaults and keeps groups only when keepGroups=%s', async keepGroups => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 140 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b'], groups: storedGroups },
      },
    });
    render(wrap(f, <Probe k="t1" />));
    await waitFor(() => expect(api.groupsReady).toBe(true));

    act(() => { api.resetPreferences({ keepGroups }); });
    await waitFor(() => expect(f.patches).toHaveLength(1));

    const expected = keepGroups
      ? { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups }
      : { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] };
    expect(f.accounts['user-a']![key]).toEqual(expected);
    expect(api.preferences).toEqual(expected);
  });

  it('S3-E3: reset while a width edit waits ensures the waiting edit does not come back', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 140 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    render(wrap(f, <Probe k="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.groupsReady).toBe(true);

    act(() => { api.onColumnSizingChange({ a: 250 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    act(() => { api.resetPreferences({ keepGroups: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    expect(f.patches).toHaveLength(1);
    expect(f.accounts['user-a']![key]).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups });
    expect(api.preferences.sizing).toEqual({});
  });

  it('S1-E4: when the first read arrives, every committed frame has the pre-read patches on it', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    const commits: CommitSnapshot[] = [];
    render(wrap(f, <Probe k="t1" onCommit={c => commits.push(c)} />));

    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 220 })); });
    commits.length = 0;

    await act(async () => { release(); });
    await waitFor(() => expect(api.groupsReady).toBe(true));

    expect(commits.length).toBeGreaterThan(0);
    for (const commit of commits) {
      expect(commit.preferences.sizing.a).toBe(220);
      if (commit.groupsReady) {
        expect(commit.preferences.sizing).toEqual({ b: 100, a: 220 });
        expect(commit.preferences.groups).toEqual(storedGroups);
      }
    }
  });

  it('S1-E2 / S1-E4: a write before the read keeps the initial pins the table declares now, not those of the mount', async () => {
    const key = await hashKey('t1');
    const f = fixture({ 'user-a': { [key]: { sizing: { b: 100 } } } });
    const release = f.holdRead('user-a');
    const pins = ['c'];
    const view = render(wrap(f, <Probe k="t1" />));
    view.rerender(wrap(f, <Probe k="t1" left={pins} />));

    act(() => { api.onColumnVisibilityChange({ d: false }); });
    await act(async () => { release(); });
    await waitFor(() => expect(f.patches).toHaveLength(1));
    await waitFor(() => expect(api.groupsReady).toBe(true));

    const expected = { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: [] };
    expect(f.accounts['user-a']![key]).toEqual(expected);
    expect(api.preferences).toEqual(expected);
  });

  it('S2-E4: when the same stored value arrives again, nothing changes and nothing is written', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const view = render(wrap(f, <Probe k="t1" />));
    await waitFor(() => expect(api.groupsReady).toBe(true));
    const before = api.preferences;

    view.rerender(wrap(f, <Probe k="t1" />));
    expect(api.preferences).toBe(before);
    expect(f.patches).toHaveLength(0);
  });

  it('S4-E4: the old owner’s held read resolving after owner change does not reach the new owner', async () => {
    const keyA = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [keyA]: { sizing: { a: 333 }, visibility: { d: false }, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
      'user-b': {},
    });
    const releaseA = f.holdRead('user-a');
    const releaseB = f.holdRead('user-b');
    render(wrap(f, <Probe k="t1" />));

    act(() => { f.switchTo('user-b'); });
    await act(async () => { releaseA(); });
    await flushMicrotasks();

    expect(api.preferences).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] });
    expect(api.groupsReady).toBe(false);

    await act(async () => { releaseB(); });
    await waitFor(() => expect(api.groupsReady).toBe(true));
    expect(api.preferences).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] });
  });

  it('S5-E1..S5-E8: preview shows stored value on read and ignores all edits, resets, old handlers, pagehide and unmount', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b'], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    const view = render(wrap(f, <Probe k="t1" />, { preview: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const keptResize = api.onColumnSizingChange;
    act(() => {
      api.onColumnSizingChange({ a: 220 });
      api.onColumnVisibilityChange({ a: false });
      api.onColumnPinningChange(false)({ left: ['a'], right: [] });
      api.onColumnOrderChange(['a']);
      api.onColumnGroupsChange(() => ({ groups: { basis: 'B1', items: [] } }), 'now');
      api.resetPreferences();
    });
    expect(api.preferences).toEqual({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] });

    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    const expectedStored = { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b'], groups: storedGroups };
    expect(api.preferences).toEqual(expectedStored);

    act(() => {
      keptResize({ a: 300 });
      api.onColumnVisibilityChange({ b: false });
      api.resetPreferences();
    });
    expect(api.preferences).toEqual(expectedStored);

    act(() => { window.dispatchEvent(new Event('pagehide')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    view.unmount();
    expect(f.patches).toHaveLength(0);
  });

  it('S1-E6 / S2-E6 / S2-E7 / S3-E6 / S4-E6 / S4-E7: pagehide and unmount send waiting writes once and never resend on timer or after owner change', async () => {
    const keyA = await hashKey('tA');
    const keyB = await hashKey('tB');
    vi.useFakeTimers();

    // S1-E6: pagehide before read sends once; later timer sends nothing.
    const f1 = fixture({ 'user-a': { [keyA]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups } } });
    const release1 = f1.holdRead('user-a');
    const v1 = render(wrap(f1, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const handed1 = vi.spyOn(activeController!, 'updateTable');
    act(() => { api.onColumnSizingChange({ a: 240 }); });
    expect(handed1).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(handed1).toHaveBeenCalledTimes(1);
    await act(async () => {
      release1();
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(handed1).toHaveBeenCalledTimes(1);
    expect(f1.patches).toHaveLength(1);
    v1.unmount();

    // S2-E6 / S2-E7: after read with nothing waiting, pagehide and unmount write nothing.
    const f2 = fixture({ 'user-a': { [keyA]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] } } });
    const v2 = render(wrap(f2, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.groupsReady).toBe(true);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    v2.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(f2.patches).toHaveLength(0);

    // S3-E6: pagehide while post-read write waits sends once; later timer sends nothing.
    const f3 = fixture({ 'user-a': { [keyA]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] } } });
    const v3 = render(wrap(f3, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const handed3 = vi.spyOn(activeController!, 'updateTable');
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 250 })); });
    expect(handed3).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(handed3).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(handed3).toHaveBeenCalledTimes(1);
    expect(f3.patches).toHaveLength(1);
    v3.unmount();

    // S4-E6 / S4-E7: owner change flushes old once; subsequent pagehide and unmount do not resend old.
    const f4 = fixture({
      'user-a': {
        [keyA]: { sizing: { a: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
        [keyB]: { sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const v4 = render(wrap(f4, <Probe k="tA" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => { api.onColumnSizingChange({ a: 270 }); });
    v4.rerender(wrap(f4, <Probe k="tB" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(f4.patches).toHaveLength(1);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    v4.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(f4.patches).toHaveLength(1);
  });

  it('S1-E8 / S2-E8: a handler kept from an old render always applies on top of the latest value', async () => {
    const key = await hashKey('t1');
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));

    // S1-E8: capture before read, make another edit, then invoke kept handler.
    const stalePreRead = api.onColumnSizingChange;
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, c: 150 })); });
    act(() => { stalePreRead(prev => ({ ...prev, a: 180 })); });
    expect(api.preferences.sizing).toEqual({ c: 150, a: 180 });

    await act(async () => { release(); });
    await waitFor(() => expect(api.groupsReady).toBe(true));
    expect(api.preferences.sizing).toEqual({ b: 100, c: 150, a: 180 });

    // S2-E8: capture after read, make another edit, then invoke kept handler.
    const stalePostRead = api.onColumnSizingChange;
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, d: 210 })); });
    act(() => { stalePostRead(prev => ({ ...prev, e: 240 })); });
    expect(api.preferences.sizing).toEqual({ b: 100, c: 150, a: 180, d: 210, e: 240 });
  });

  it('S1-E9..S5-E9 (StrictMode): edit before read, read, edit after read, and unmount with waiting write send each write once', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    const view = render(wrap(f, <Probe k="t1" />, { strict: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // Edit before read (later) -> read arrives -> timer flushes once.
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 220 })); });
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.groupsReady).toBe(true);
    expect(f.patches).toHaveLength(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set[key]).toEqual({
      sizing: { b: 100, a: 220 },
      visibility: {},
      pinning: { left: [], right: [] },
      order: [],
      groups: storedGroups,
    });

    // Edit after read (now) -> sent once.
    act(() => { api.onColumnVisibilityChange({ d: false }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(f.patches).toHaveLength(2);

    // Waiting edit on unmount -> sent once.
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, c: 260 })); });
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(f.patches).toHaveLength(3);
    expect(f.accounts['user-a']![key]).toEqual({
      sizing: { b: 100, a: 220, c: 260 },
      visibility: { d: false },
      pinning: { left: [], right: [] },
      order: [],
      groups: storedGroups,
    });
  });

  it('S1-E9 / S3-E9 (dropped render while read arrives): suspended transition does not mutate the store during render and writes once after commit', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: [], right: [] }, order: [], groups: storedGroups },
      },
    });

    let resolveHash!: (hash: string | null) => void;
    const suspendGate = deferred<void>();
    let suspendNow = false;
    function Suspender({ active }: { active: boolean }) {
      if (active && suspendNow) throw suspendGate.promise;
      return null;
    }

    // The controller is ready first; then the table key answers inside the transition, so the read arrives in a render that suspends.
    const Controller = () => { activeController = usePreferenceController(); return null; };
    const view = render(wrap(f, <Controller />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const setTableKeySpy = vi.spyOn(activeController!, 'tableKey').mockReturnValueOnce({
      then: (cb: (h: string | null) => void) => { resolveHash = cb; },
    } as unknown as Promise<string | null>);

    const committed: { current: CommitSnapshot | null } = { current: null };
    let triggerTransition!: () => void;
    function Harness() {
      const [phase, setPhase] = useState(0);
      triggerTransition = () => {
        suspendNow = true;
        startTransition(() => {
          resolveHash(key);
          setPhase(1);
        });
      };
      return (
        <Suspense fallback={null}>
          <Probe k="t1" onCommit={c => { committed.current = c; }} />
          <Suspender active={phase > 0} />
        </Suspense>
      );
    }

    view.rerender(wrap(f, <Harness />));
    expect(setTableKeySpy).toHaveBeenCalledOnce();
    expect(committed.current?.groupsReady).toBe(false);

    // Make a pre-read width edit.
    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 220 })); });
    expect(committed.current?.preferences.sizing).toEqual({ a: 220 });

    // Start a transition where the read arrives AND a sibling suspends -> render is dropped!
    act(() => { triggerTransition(); });

    // While suspended, the committed UI must NOT have been mutated by arrive() during render.
    expect(committed.current?.groupsReady).toBe(false);
    expect(committed.current?.preferences.sizing).toEqual({ a: 220 });
    expect(committed.current?.preferences.groups).toBeUndefined();

    // Release suspension so the transition commits.
    suspendNow = false;
    await act(async () => {
      suspendGate.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(committed.current?.groupsReady).toBe(true);
    expect(committed.current?.preferences.sizing).toEqual({ b: 100, a: 220 });
    expect(committed.current?.preferences.groups).toEqual(storedGroups);

    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.set[key]).toEqual({
      sizing: { b: 100, a: 220 },
      visibility: { d: false },
      pinning: { left: [], right: [] },
      order: [],
      groups: storedGroups,
    });
  });

  it('S4-E9 (dropped render while owner changes): suspended owner switch keeps the current owner intact until commit and writes once', async () => {
    const keyA = await hashKey('tA');
    const keyB = await hashKey('tB');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [keyA]: { sizing: { a: 100 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
        [keyB]: { sizing: { b: 200 }, visibility: {}, pinning: { left: [], right: [] }, order: [] },
      },
    });
    const suspendGate = deferred<void>();
    let suspendNow = false;
    function Suspender({ active }: { active: boolean }) {
      if (active && suspendNow) throw suspendGate.promise;
      return null;
    }
    let switchKey!: () => void;
    const committed: { current: CommitSnapshot | null } = { current: null };
    function Harness() {
      const [k, setK] = useState('tA');
      switchKey = () => {
        suspendNow = true;
        startTransition(() => setK('tB'));
      };
      return (
        <Suspense fallback={null}>
          <Probe k={k} onCommit={c => { committed.current = c; }} />
          <Suspender active={k === 'tB'} />
        </Suspense>
      );
    }

    render(wrap(f, <Harness />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(committed.current?.preferences.sizing).toEqual({ a: 100 });

    act(() => { api.onColumnSizingChange({ a: 240 }); });
    act(() => { switchKey(); });

    // Transition suspended: tA is still committed and not prematurely flushed.
    expect(committed.current?.preferences.sizing).toEqual({ a: 240 });
    expect(f.patches).toHaveLength(0);

    suspendNow = false;
    await act(async () => {
      suspendGate.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    // Now tB committed, tA flushed once.
    expect(f.patches).toHaveLength(1);
    expect(f.accounts['user-a']![keyA]).toMatchObject({ sizing: { a: 240 } });
    expect(committed.current?.preferences.sizing).toEqual({ b: 200 });

    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(f.patches).toHaveLength(1);
  });

  it('browser-storage E6: pagehide flushes a waiting width edit once and the later timer sends nothing', () => {
    vi.useFakeTimers();
    const write = vi.spyOn(localStorage, 'setItem');
    const { result } = renderHook(() => useColumnPreferences('browser-pagehide'));
    act(() => { result.current.onColumnSizingChange({ a: 185 }); });
    expect(write).not.toHaveBeenCalled();

    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:browser-pagehide')!).sizing).toEqual({ a: 185 });

    act(() => { vi.advanceTimersByTime(400); });
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('controller without updateTable (S1-E5 and S3-E4)', () => {
  it('S1-E5 (no updateTable): deadline before the first read sends the whole value via setTable once', async () => {
    vi.useFakeTimers();
    const f = fixture({ 'user-a': {} });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const spySetTable = vi.spyOn(activeController!, 'setTable');
    delete (activeController as unknown as Record<string, unknown>).updateTable;

    act(() => { api.onColumnSizingChange({ a: 215 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(spySetTable).toHaveBeenCalledTimes(1);
    expect(spySetTable).toHaveBeenCalledWith('t1', {
      sizing: { a: 215 },
      visibility: {},
      pinning: { left: [], right: [] },
      order: [],
    });
    release();
  });

  it('S3-E4 (no updateTable): first read arriving while a write waits merges and sends the merged value via setTable at 300 ms', async () => {
    const key = await hashKey('t1');
    vi.useFakeTimers();
    const f = fixture({
      'user-a': {
        [key]: { sizing: { b: 100 }, visibility: { d: false }, pinning: { left: ['c'], right: [] }, order: ['c', 'b'], groups: storedGroups },
      },
    });
    const release = f.holdRead('user-a');
    render(wrap(f, <Probe k="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const spySetTable = vi.spyOn(activeController!, 'setTable');
    delete (activeController as unknown as Record<string, unknown>).updateTable;

    act(() => { api.onColumnSizingChange(prev => ({ ...prev, a: 225 })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(spySetTable).not.toHaveBeenCalled();

    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.groupsReady).toBe(true);
    expect(spySetTable).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(99); });
    expect(spySetTable).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(spySetTable).toHaveBeenCalledTimes(1);
    expect(spySetTable).toHaveBeenCalledWith('t1', {
      sizing: { b: 100, a: 225 },
      visibility: { d: false },
      pinning: { left: ['c'], right: [] },
      order: ['c', 'b'],
      groups: storedGroups,
    });
  });
});

describe('#4932 two windows over a whole-key preference store', () => {
  const key = 't1';
  const hash = `columns:h1_${createHash('sha256').update(key).digest('hex')}`;
  const otherGroups = { basis: 'B1', items: [{ id: 'G2', label: 'Other Group', members: ['b'] }] };

  function twoWindows(seed: JsonValue = {}) {
    let values = { [hash]: seed } as Record<string, JsonValue>;
    const session = sessionOf('user-a');
    function windowAdapter() {
      const read = vi.fn(async () => ok(values));
      const patch = vi.fn<PlatformAdapter['patchPreferences']>(async body => {
        values = { ...values, ...body.set };
        for (const key of body.remove ?? []) delete values[key];
        return ok(values);
      });
      const adapter = testAdapter({ session: () => session, readPreferences: read, patchPreferences: patch });
      let result!: ReturnType<typeof useColumnPreferences>;
      let controller!: PreferenceController;
      function WindowTable() {
        result = useColumnPreferences(key);
        controller = usePreferenceController()!;
        return null;
      }
      const tree = () => <I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter}><WindowTable /></PlatformProvider></I18nProvider>;
      return {
        read, patch, tree,
        async open() {
          const view = render(tree());
          await flushMicrotasks();
          expect(result.groupsReady).toBe(true);
          return { view, controller, result: () => result, shown: () => result.preferences };
        },
      };
    }
    return { a: windowAdapter(), b: windowAdapter(), stored: () => values[hash] };
  }

  const refresh = (c: PreferenceController) => (c as PreferenceController & { refresh(): void }).refresh();
  const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  const resize = (a: Awaited<ReturnType<ReturnType<typeof twoWindows>['a']['open']>>, width: number) => act(() => a.result().onColumnSizingChange({ a: width }));
  const holdRead = (a: ReturnType<typeof twoWindows>['a']) => {
    const gate = deferred<void>();
    a.read.mockImplementationOnce(async () => { await gate.promise; return a.read(); });
    return () => act(async () => { gate.resolve(); });
  };
  const bGroups = async (f: ReturnType<typeof twoWindows>, groups = otherGroups) => {
    const b = await f.b.open();
    await act(async () => { b.result().onColumnGroupsChange(() => ({ groups }), 'now'); });
    expect(f.stored()).toMatchObject({ groups });
    b.view.unmount();
  };

  it('row 1: a clean table adopts the other window’s groups without saving', async () => {
    const f = twoWindows();
    const a = await f.a.open();
    await bGroups(f);
    await act(async () => refresh(a.controller));
    expect(a.shown().groups).toEqual(otherGroups);
    expect(f.a.patch).not.toHaveBeenCalled();
  });

  it('row 12: an edit queued during a save keeps both edits on screen and in storage', async () => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    const gate = deferred<void>();
    const patch = f.a.patch.getMockImplementation()!;
    f.a.patch.mockImplementationOnce(async body => {
      await gate.promise;
      return patch(body);
    });
    resize(a, 170);
    await advance(300);
    await act(async () => a.result().onColumnVisibilityChange({ b: false }));
    expect(a.shown()).toMatchObject({ sizing: { a: 170 }, visibility: { b: false } });
    expect(f.a.patch).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve());
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, visibility: { b: false } });
    expect(f.a.patch).toHaveBeenCalledTimes(2);
  });

  it('row 13: the later save wins for the same column width', async () => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    const b = await f.b.open();
    resize(b, 150);
    await advance(300);
    await act(async () => refresh(a.controller));
    resize(a, 170);
    await advance(300);
    expect(a.shown().sizing).toEqual({ a: 170 });
    expect(f.stored()).toMatchObject({ sizing: { a: 170 } });
  });

  it('row 20: an equal independent snapshot preserves the shown object', async () => {
    const f = twoWindows({ groups: otherGroups, sizing: { a: 170 } });
    const a = await f.a.open();
    const shown = a.shown();
    f.a.read.mockResolvedValueOnce(ok({ [hash]: structuredClone(f.stored()!) }));
    await act(async () => refresh(a.controller));
    expect(a.shown()).toBe(shown);
    expect(f.a.patch).not.toHaveBeenCalled();
  });

  it('rows 10 and 27: a failed width hash keeps the edit until a visibility edit recovers both', async () => {
    vi.useFakeTimers();
    const f = fixture({ 'user-a': { [hash]: { groups: otherGroups } } });
    const digest = vi.mocked(crypto.subtle.digest);
    digest.mockRejectedValueOnce(new Error('hash unavailable')).mockRejectedValueOnce(new Error('hash unavailable'));
    const commits: CommitSnapshot[] = [];
    render(wrap(f, <Probe k={key} onCommit={snapshot => commits.push(snapshot)} />));
    await flushMicrotasks();
    act(() => api.onColumnSizingChange({ a: 170 }));
    await advance(300);
    expect(api.preferences.sizing).toEqual({ a: 170 });
    expect(activeController!.state().failure).toBe('write');
    expect(f.patches).toHaveLength(0);

    const before = commits.length;
    await act(async () => api.onColumnVisibilityChange({ b: false }));
    expect(commits.slice(before).length).toBeGreaterThan(0);
    for (const { preferences } of commits.slice(before)) {
      expect(preferences).toMatchObject({ sizing: { a: 170 }, visibility: { b: false } });
    }
    expect(api.preferences.groups).toEqual(otherGroups);
    expect(f.accounts['user-a']![hash]).toMatchObject({ sizing: { a: 170 }, visibility: { b: false }, groups: otherGroups });
  });

  it.each(['read', 'import'] as const)('row 25: relative edits survive a failed first %s', async step => {
    vi.useFakeTimers();
    const f = fixture({ 'user-a': { [hash]: { groups: otherGroups } } });
    const read = f.adapter.readPreferences.bind(f.adapter);
    if (step === 'read') vi.spyOn(f.adapter, 'readPreferences').mockRejectedValueOnce(new Error('offline'));
    else {
      vi.spyOn(f.adapter, 'readPreferences').mockResolvedValueOnce({
        ...ok(f.accounts['user-a']!), data: { values: f.accounts['user-a']!, importedAt: null },
      });
      vi.spyOn(f.adapter, 'importPreferences')
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(async () => ok(f.accounts['user-a']!));
    }
    render(wrap(f, <Probe k={key} />));
    await flushMicrotasks();
    expect(activeController!.state().failure).toBe(step);
    const gate = deferred<void>();
    if (step === 'read') vi.mocked(f.adapter.readPreferences).mockImplementationOnce(async signal => {
      await gate.promise;
      return read(signal);
    });
    else vi.mocked(f.adapter.importPreferences).mockImplementationOnce(async () => {
      await gate.promise;
      return ok(f.accounts['user-a']!);
    });
    await act(async () => api.onColumnVisibilityChange({ b: false }));
    expect(api.preferences.visibility).toEqual({ b: false });
    expect(f.patches).toHaveLength(0);
    await act(async () => gate.resolve());
    expect(api.preferences.groups).toEqual(otherGroups);
    expect(f.accounts['user-a']![hash]).toMatchObject({ visibility: { b: false }, groups: otherGroups });
  });

  it('row 28b: pagehide keeps an edit until a return read can save it', async () => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    await bGroups(f);
    f.a.read.mockRejectedValue(new Error('offline'));
    await act(async () => refresh(a.controller));
    resize(a, 170);
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(a.shown().sizing).toEqual({ a: 170 });
    expect(f.a.patch).not.toHaveBeenCalled();
    f.a.read.mockReset().mockImplementation(f.b.read);
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(a.shown()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
  });

  it.each([2, 3])('row %s: a table that saved before adopts another window’s group and retains it on save', async row => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    resize(a, 130);
    await advance(300);
    await bGroups(f);
    await act(async () => { refresh(a.controller); });
    if (row === 3) { resize(a, 170); await advance(300); }
    expect(f.stored()).toMatchObject({ sizing: { a: row === 2 ? 130 : 170 }, groups: otherGroups });
    expect(a.shown()).toMatchObject({ sizing: { a: row === 2 ? 130 : 170 }, groups: otherGroups });
    expect(f.a.patch).toHaveBeenCalledTimes(row === 2 ? 1 : 2);
  });

  it.each([4, 6])('row %s: read arrival rebases a width before or after its deadline', async row => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    await bGroups(f);
    const release = holdRead(f.a);
    act(() => refresh(a.controller));
    resize(a, 170);
    expect(a.shown().sizing).toEqual({ a: 170 });
    await advance(row === 4 ? 300 : 250);
    expect(f.a.patch).not.toHaveBeenCalled();
    await release();
    expect(a.shown()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
    if (row === 6) {
      await advance(49);
      expect(f.a.patch).not.toHaveBeenCalled();
      await advance(1);
    }
    expect(f.a.patch).toHaveBeenCalledTimes(1);
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
  });

  it.each(['retry', 'pagehide', 'replacement'] as const)('rows 5 new, 28a, 28c: a failed return read guards the width through %s', async next => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    await bGroups(f);
    const failed = deferred<void>();
    const rejectRead = async () => { await failed.promise; throw new Error('offline'); };
    f.a.read.mockImplementation(rejectRead);
    act(() => refresh(a.controller));
    resize(a, 170);
    if (next === 'pagehide') await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    else await advance(300);
    await act(async () => { failed.resolve(); });
    expect(a.shown().sizing).toEqual({ a: 170 });
    expect(f.a.patch).not.toHaveBeenCalled();
    expect(a.controller.state().failure).toBe('write');
    expect(f.stored()).toMatchObject({ groups: otherGroups });
    if (next === 'pagehide') return;
    f.a.read.mockReset().mockImplementation(f.b.read);
    if (next === 'retry') await act(async () => { a.controller.retry(); });
    else a.view.unmount();
    const active = next === 'replacement' ? await f.a.open() : a;
    expect(active.shown()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
  });

  it('C2: re-reading an applied save with a lost reply preserves both member edits', async () => {
    const groups = { basis: 'B1', items: [{ id: 'G', members: ['a'] }, { id: 'H', members: ['b'] }] };
    const f = twoWindows({ groups });
    const a = await f.a.open();
    const release = holdRead(f.a);
    act(() => refresh(a.controller));
    const patch = f.a.patch.getMockImplementation()!;
    f.a.patch.mockImplementationOnce(async body => {
      await patch(body);
      throw new Error('reply lost');
    });
    await act(async () => {
      a.result().onColumnGroupsChange(previous => ({ groups: setColumnGroupMembers(previous.groups!, 'G', ['a', 'x']) }), 'now');
      a.result().onColumnGroupsChange(previous => ({ groups: setColumnGroupMembers(previous.groups!, 'H', ['x']) }), 'now');
    });
    await release();
    const expected = { ...groups, items: [{ id: 'G', members: ['a'] }, { id: 'H', members: ['x'] }] };
    const body = { set: { [hash]: { ...a.shown(), groups: expected } } };
    expect(f.a.patch.mock.calls).toEqual([[body]]);
    expect(f.stored()).toEqual(body.set[hash]);
    expect(a.controller.state().failure).toBe('write');

    const secondRead = holdRead(f.a);
    act(() => a.controller.retry());
    await secondRead();
    expect(a.controller.get(hash)).toEqual(body.set[hash]);
    expect(f.a.patch.mock.calls).toEqual([[body]]);
    expect(f.stored()).toEqual(body.set[hash]);
    expect(a.controller.state().failure).toBeNull();
  });

  it.each(['label', 'width', 'another group'] as const)('C2: a lost reply preserves B’s %s', async field => {
    const groups = { basis: 'B1', items: [
      { id: 'G', label: 'Group G', width: 180, members: ['a'] },
      { id: 'H', label: 'Old', width: 180, members: ['b'] },
    ] };
    const f = twoWindows({ groups });
    const a = await f.a.open();
    const b = await f.b.open();
    const change = field === 'label' ? { label: 'New' } : field === 'width' ? { width: 240 } : {};
    await act(async () => b.result().onColumnGroupsChange(previous => ({
      groups: { ...groups, items: previous.groups!.items.map(item => item.id === 'H' ? { ...item, ...change } : item) },
    }), 'now'));
    const release = holdRead(f.a);
    act(() => refresh(a.controller));
    const patch = f.a.patch.getMockImplementation()!;
    f.a.patch.mockImplementationOnce(async body => {
      await patch(body);
      throw new Error('reply lost');
    });
    await act(async () => {
      a.result().onColumnGroupsChange(previous => ({ groups: setColumnGroupMembers(previous.groups!, 'G', ['a', 'x']) }), 'now');
      a.result().onColumnGroupsChange(previous => ({ groups: setColumnGroupMembers(previous.groups!, 'H', ['x']) }), 'now');
    });
    await release();
    const savedGroups = { ...groups, items: [groups.items[0]!, { ...groups.items[1]!, ...change, members: ['x'] }] };
    const saved = { ...a.shown(), groups: savedGroups };
    expect(f.a.patch.mock.calls).toEqual([[{ set: { [hash]: saved } }]]);
    expect(f.stored()).toEqual(saved);
    const withOther = {
      ...saved, groups: { ...savedGroups, items: [...savedGroups.items, ...otherGroups.items] },
    };
    if (field === 'another group') {
      await act(async () => refresh(b.controller));
      await act(async () => b.result().onColumnGroupsChange(() => ({ groups: withOther.groups }), 'now'));
      expect(f.stored()).toEqual(withOther);
    }
    await act(async () => a.controller.retry());
    // Stored group array position is independent of column order.
    const final = field === 'another group' ? {
      ...saved, groups: {
        ...savedGroups, items: expect.arrayContaining(withOther.groups.items),
      },
    } : saved;
    expect(a.controller.get(hash)).toEqual(final);
    expect(a.shown()).toEqual(final);
    expect(f.stored()).toEqual(final);
    expect(a.shown().groups?.items).toHaveLength(field === 'another group' ? 3 : 2);
    expect(f.a.patch.mock.calls).toEqual(field === 'another group'
      ? [[{ set: { [hash]: saved } }], [{ set: { [hash]: final } }]]
      : [[{ set: { [hash]: saved } }]]);
    expect(a.controller.state().failure).toBeNull();
  });

  it('row 21: a failed save is rebuilt from the other window’s settings on retry', async () => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    f.a.patch.mockRejectedValueOnce(new Error('offline'));
    resize(a, 170);
    await advance(300);
    expect(a.shown().sizing).toEqual({ a: 170 });
    expect(a.controller.state().failure).toBe('write');
    await bGroups(f);
    await act(async () => { a.controller.retry(); });
    expect(a.shown()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
  });

  it.each(['held', 'saving'] as const)('row 22: remembers a return while another key is %s', async situation => {
    vi.useFakeTimers();
    const f = twoWindows();
    const a = await f.a.open();
    const gate = deferred<void>();
    if (situation === 'held') {
      const internal = a.controller as PreferenceController & { hold(key: string, apply: () => JsonValue, delay: number): void };
      act(() => internal.hold('recents', () => [], 1000));
    } else {
      const originalPatch = f.a.patch.getMockImplementation()!;
      f.a.patch.mockImplementationOnce(async body => {
        const answer = await originalPatch(body);
        await gate.promise;
        return answer;
      });
      await act(async () => { a.controller.set('favorites', ['x']); });
    }
    await bGroups(f);
    act(() => refresh(a.controller));
    resize(a, 170);
    expect(a.shown().sizing).toEqual({ a: 170 });
    await advance(300);
    await act(async () => { gate.resolve(); });
    expect(a.shown()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
    expect(f.stored()).toMatchObject({ sizing: { a: 170 }, groups: otherGroups });
  });

  it.each(['add', 'rename'] as const)('row 23: a group width preserves a concurrent %s', async change => {
    vi.useFakeTimers();
    const first = { basis: 'B1', items: [{ id: 'G1', label: 'First', members: ['c'] }] };
    const changed = change === 'add'
      ? { ...first, items: [...first.items, ...otherGroups.items] }
      : { ...first, items: [{ ...first.items[0]!, label: 'Renamed' }] };
    const f = twoWindows({ groups: first });
    const a = await f.a.open();
    await bGroups(f, changed);
    const release = holdRead(f.a);
    act(() => refresh(a.controller));
    act(() => a.result().onColumnGroupsChange(previous => ({
      groups: { ...first, items: previous.groups!.items.map(item => ({ ...item, width: 240 })) },
    }), 'later'));
    await advance(300);
    await release();
    const groups = { ...changed, items: changed.items.map(item => item.id === 'G1' ? { ...item, width: 240 } : item) };
    expect(a.shown().groups).toEqual(groups);
    expect(f.stored()).toMatchObject({ groups });
  });
});


const groupOperations = (['G', 'H'] as const).flatMap((id, index) => {
  type Groups = NonNullable<Preferences['groups']>;
  const own = index === 0 ? 'a' : 'b';
  return [
    { name: `create near ${id}`, apply: (g: Groups) => createColumnGroup(g, 'New', [own, 'x'], [], () => id) },
    { name: `set members of ${id}`, apply: (g: Groups) => setColumnGroupMembers(g, id, id === 'G' ? [own, 'x'] : ['x']) },
    { name: `rename ${id}`, apply: (g: Groups) => renameColumnGroup(g, id, `Renamed ${id}`) },
    { name: `resize ${id}`, apply: (g: Groups) => setColumnGroupWidth(g, id, 205) },
    { name: `ungroup ${id}`, apply: (g: Groups) => ungroupColumns(g, id) },
  ];
});

it.each(groupOperations.flatMap(first => groupOperations.map(second => ({ first, second }))))(
  'C2 replay of $first.name then $second.name',
  ({ first, second }) => {
    const initial: Preferences = {
      sizing: {}, visibility: {}, pinning: {}, order: [],
      groups: { basis: 'B1', items: [{ id: 'G', members: ['a'] }, { id: 'H', members: ['b'] }] },
    };
    const step = (before: Preferences, operation: typeof first) => ({ ...before, groups: operation.apply(before.groups!) });
    const middle = step(initial, first);
    const expected = step(middle, second);
    const edits = [diffPreferences(initial, middle), diffPreferences(middle, expected)];
    const replay = (base: Preferences) => edits.reduce((value, edit) => edit === null ? value : applyEdit(value, edit), base);
    expect(replay(initial)).toEqual(expected);
    expect(replay(expected)).toEqual(expected);
  },
);


it.each(['label', 'width'] as const)('C2: a %s edit leaves a remotely removed group absent', field => {
  const initial: Preferences = {
    sizing: {}, visibility: {}, pinning: {}, order: [],
    groups: { basis: 'B1', items: [{ id: 'G', members: ['a'] }, { id: 'H', members: ['b'] }] },
  };
  const local = field === 'label' ? renameColumnGroup(initial.groups!, 'G', 'Renamed')
    : setColumnGroupWidth(initial.groups!, 'G', 205);
  const remote = { ...initial, groups: ungroupColumns(initial.groups!, 'G') };
  expect(applyEdit(remote, diffPreferences(initial, { ...initial, groups: local })!)).toEqual(remote);
});
