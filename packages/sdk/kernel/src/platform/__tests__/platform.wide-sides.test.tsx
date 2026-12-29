import { useContext } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, useOpenBeside, type HostPlatform, type LeaveRequest, type OpenBeside } from '../../host';
import { MainTabContext, type MainTabs } from '../contexts';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features, ...extra,
});
const MENUS = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'm0' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: MENUS.map((id, i) => entry(id, i === 0 ? { primary: true } : {})),
});
const session = testSession(['platform:view']);
const address = '/mars/m0?v=1&from=2026-09-01T00%3A00%3A00&to=2026-10-01T00%3A00%3A00&scopeId=S1';
const range = { from: '2026-09-24T07:00:00', to: '2026-09-24T22:00:00' };
const screen = (menuId: string, query = '?v=1') => ({ menuId, params: {}, query });

let tabs: ReturnType<typeof useMainTab>;
let mainTabsApi: MainTabs;
let beside: OpenBeside | null;
let leave: LeaveRequest | null;
const sideHosts = new Map<string, HostPlatform>();

function Harness({ dirty = new Set<string>() }: { dirty?: ReadonlySet<string> }) {
  tabs = useMainTab();
  mainTabsApi = useContext(MainTabContext)!;
  beside = useOpenBeside();
  leave = useLeaveRequest();
  useUnsavedGuard(dirty.has('main'));
  return <>
    {tabs.sides.map(({ id }) => (
      <SideScreenProvider key={id} side={id} onLeave={vi.fn()}>
        <SideProbe id={id} dirty={dirty.has(id)} />
      </SideScreenProvider>
    ))}
  </>;
}
function SideProbe({ id, dirty }: { id: string; dirty: boolean }) {
  sideHosts.set(id, useHostPlatform());
  useUnsavedGuard(dirty);
  return null;
}

let tabSeq = 0;
const nextTabId = () => `wide-tab-${++tabSeq}`;

const tree = (dirty?: ReadonlySet<string>) => (
  <I18nProvider>
    <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
      <Harness dirty={dirty} />
    </PlatformProvider>
  </I18nProvider>
);
const mount = (dirty?: ReadonlySet<string>) => render(tree(dirty));

beforeEach(() => {
  sideHosts.clear();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', address);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('useMainTab().closeSide (#4523)', () => {
  it('closes only the named side pane and leaves the others untouched', () => {
    mount();
    act(() => { tabs.open(nextTabId(), address, { side: [{ id: 's1', screen: screen('m1') }, { id: 's2', screen: screen('m2') }] }); });
    expect(tabs.sides.map(s => [s.id, s.screen.menuId])).toEqual([['s1', 'm1'], ['s2', 'm2']]);

    let ok = false;
    const onWritten = vi.fn();
    act(() => { ok = tabs.closeSide('s1', { onWritten }); });
    expect([ok, onWritten.mock.calls.length, tabs.sides.map(s => [s.id, s.screen.menuId])]).toEqual([true, 1, [['s2', 'm2']]]);

    // Closing an already-gone id returns false and does not touch s2
    act(() => { ok = tabs.closeSide('s1'); });
    expect([ok, tabs.sides.map(s => s.id)]).toEqual([false, ['s2']]);
  });

  it('asks the unsaved-input guard only when the closed side pane itself has unsaved input', () => {
    const view = mount();
    act(() => { tabs.open(nextTabId(), address, { side: [{ id: 's1', screen: screen('m1') }, { id: 's2', screen: screen('m2') }] }); });
    view.rerender(tree(new Set(['main', 's2'])));

    // s1 is clean while main and s2 are dirty -> closes immediately without asking
    act(() => { expect(tabs.closeSide('s1')).toBe(true); });
    expect([leave, tabs.sides.map(s => s.id)]).toEqual([null, ['s2']]);

    // s2 is dirty -> asks before closing
    act(() => { expect(tabs.closeSide('s2')).toBe(false); });
    expect(leave).not.toBeNull();
    expect(tabs.sides.map(s => s.id)).toEqual(['s2']);

    act(() => { leave!.confirm(); });
    expect(tabs.sides).toEqual([]);
    view.unmount();
  });

  it('prevents a late write of a closed side pane from reaching another pane that shifted into its position', () => {
    mount();
    act(() => { tabs.open(nextTabId(), address, { side: [{ id: 's1', screen: screen('m1') }, { id: 's2', screen: screen('m2') }] }); });
    const staleS1 = sideHosts.get('s1')!;
    act(() => { tabs.closeSide('s1'); });
    const afterClose = tabs.sides;
    expect(afterClose.map(s => [s.id, s.screen.menuId])).toEqual([['s2', 'm2']]);

    // Fire a late write from the closed s1 (both through the unmounted screen and directly by id) -> must not reach s2 (now at index 0)
    act(() => { staleS1.setPage({ q: 'leaked' }); });
    act(() => {
      expect(mainTabsApi.writeSide(tabs.screenKey, { do: 'edit', id: 's1', screen: screen('m1', '?q=leaked') }, { kind: 'navigate' })).toBe(false);
    });
    expect(tabs.sides).toEqual(afterClose);
    expect(new URLSearchParams(tabs.sides[0]!.screen.query).get('q')).toBeNull();
  });
});

describe('useOpenBeside().open with multiple side panes (#4523)', () => {
  it('replaces when zero or one side screen is open (as today)', () => {
    mount();
    act(() => { expect(beside!.open('m1', range)).toBe(true); });
    const firstId = tabs.sides[0]!.id;
    expect(tabs.sides.map(s => [s.id, s.screen.menuId])).toEqual([[expect.stringMatching(/^(side~)?s[a-z0-9]+$/), 'm1']]);

    act(() => { expect(beside!.open('m2', range)).toBe(true); });
    expect(tabs.sides.map(s => [s.id, s.screen.menuId])).toEqual([[expect.stringMatching(/^(side~)?s[a-z0-9]+$/), 'm2']]);
    expect(tabs.sides[0]!.id).not.toBe(firstId);
  });

  it('with several side screens replaces the one of the same menu, else adds a pane up to the cap of seven sides', () => {
    mount();
    act(() => { tabs.open(nextTabId(), address, { side: [{ id: 's1', screen: screen('m1') }, { id: 's2', screen: screen('m2') }] }); });

    // Same menu (m2) is already there -> replaces s2 in place
    act(() => { expect(beside!.open('m2', range)).toBe(true); });
    expect(tabs.sides.map(s => [s.id, s.screen.menuId])).toEqual([['s1', 'm1'], ['s2', 'm2']]);
    expect(new URLSearchParams(tabs.sides[1]!.screen.query).get('from')).toBe(range.from);

    // Different menu (m3) not there -> adds a third side pane
    act(() => { expect(beside!.open('m3', range)).toBe(true); });
    expect(tabs.sides.map(s => s.screen.menuId)).toEqual(['m1', 'm2', 'm3']);

    // Add up to 7 side panes (8 screens total)
    for (const m of ['m4', 'm5', 'm6', 'm7']) {
      act(() => { expect(beside!.open(m, range)).toBe(true); });
    }
    expect(tabs.sides).toHaveLength(7);

    // At the cap: a menu not there returns false and leaves sides untouched, and is marked full while open menus are not
    expect(beside!.maxScreens).toBe(8);
    expect(beside!.menus.find(({ menu }) => menu.id === 'm8')?.full).toBe(true);
    expect(beside!.menus.find(({ menu }) => menu.id === 'm1')?.full).toBeFalsy();
    const beforeCap = tabs.sides;
    act(() => { expect(beside!.open('m8', range)).toBe(false); });
    expect(tabs.sides).toBe(beforeCap);

    // At the cap: a menu already there (m1) still replaces it and returns true
    act(() => { expect(beside!.open('m1', range)).toBe(true); });
    expect(tabs.sides).toHaveLength(7);
    expect(new URLSearchParams(tabs.sides[0]!.screen.query).get('from')).toBe(range.from);
  });
});

it('a close whose entry the browser dropped is no close, and Forward still asks about input typed after it', async () => {
  const move = async (go: () => void) => { await act(async () => { const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); }); go(); await popped; }); };
  const view = mount();
  act(() => { tabs.setSide(screen('m1')); });
  const { id } = tabs.sides[0]!;
  act(() => { tabs.closeSide(id); });
  await move(() => { window.history.back(); });
  expect(tabs.sides.map(one => one.id)).toEqual([id]);

  const onWritten = vi.fn();
  const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
  let written: boolean | undefined;
  act(() => { written = tabs.closeSide(id, { onWritten }); });
  push.mockRestore();
  expect([written, onWritten.mock.calls.length, tabs.sides.length]).toEqual([false, 0, 1]);

  view.rerender(tree(new Set([id])));
  await move(() => { window.history.forward(); });
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });
  expect([leave !== null, tabs.sides.length]).toEqual([true, 1]);
});
