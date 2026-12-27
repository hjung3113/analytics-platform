// #4754 Part A: when a compact arrangement changes (`sameArrangement` is false), the new arrangement is placed
// as declared and only the active tab of each former group carries over (rule 1-4).
import { useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { groupId, spaceId, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { SideScreenProvider, useHostPlatform, useMainTabOptional, type PaneScreen } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeTabs, groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import { workspaceStorageKeys } from '../state/storage';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

const text = (ko: string) => ({ ko, en: ko });
const role = (id: string) => ({ title: text(id), render: () => <span>{id}</span> });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const branch = (dir: 'row' | 'column', ...parts: [number, PanelWorkspaceLayout][]): PanelWorkspaceLayout =>
  ({ type: 'branch', dir, sizes: parts.map(([weight]) => weight), children: parts.map(([, child]) => child) });

const observer = installResizeObserver();
beforeEach(() => {
  vi.stubGlobal('innerHeight', 700);
  observer.resize(1200, 700);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const FIVE = ['overview', 'detail', 'notes', 'trend', 'extra'];
const FOUR = ['overview', 'detail', 'notes', 'trend'];

// Two distinct compact arrangements mirroring HW Time's `trendInTab` switch (column + split <-> split).
const stackedTrend = (): PanelWorkspaceLayout => branch('column',
  [60, branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')])],
  [40, group('trend')],
);
const tabbedTrend = (): PanelWorkspaceLayout => branch('row',
  [50, group('overview', 'notes', 'trend')],
  [50, group('detail', 'extra')],
);

const withCompactLayout = (ids: string[], compactLayout: PanelWorkspaceLayout, extra?: Partial<PanelWorkspaceProps>): PanelWorkspaceProps => ({
  persistKey: 'compact-front', label: text('Compact Front'), initialPreset: 'base',
  panels: ids.map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) })),
  presets: [{ id: 'base', label: text('Base'), layout: group(...ids) }],
  compactLayout,
  ...extra,
});

const withCompactPreset = (ids: string[], presetId: string, presets: { id: string; layout: PanelWorkspaceLayout }[], extra?: Partial<PanelWorkspaceProps>): PanelWorkspaceProps => ({
  persistKey: 'compact-front', label: text('Compact Front'), initialPreset: 'base',
  panels: ids.map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) })),
  presets: [
    { id: 'base', label: text('Base'), layout: group(...ids) },
    ...presets.map(({ id, layout }) => ({ id, label: text(id), layout })),
  ],
  compactPreset: presetId,
  ...extra,
});

async function mountSteps(steps: Record<string, PanelWorkspaceProps>, start: string) {
  const storage = memoryStorage();
  const writes: string[] = [];
  const trackedStorage = {
    getItem: (key: string) => storage.getItem(key),
    setItem: (key: string, value: string) => { writes.push(key); storage.setItem(key, value); },
    removeItem: (key: string) => { writes.push(`remove:${key}`); storage.removeItem(key); },
  };
  function Menu() {
    const [step, setStep] = useState(start);
    return <I18nProvider>
      {Object.keys(steps).map(id => <button key={id} onClick={() => { setStep(id); }}>{`step ${id}`}</button>)}
      <PanelWorkspace {...steps[step]!} persistence={{ key: 'compact-front-test', storage: trackedStorage }} />
    </I18nProvider>;
  }
  render(<Menu />);
  await screen.findByRole('tab', { name: 'overview' });
  act(() => { observer.resize(700, 700); });
  return { storage, writes };
}

const go = (step: string) => userEvent.click(screen.getByRole('button', { name: `step ${step}` }));
const shows = (...groups: string[][]) => waitFor(() => { expect(groupsOnScreen()).toEqual(groups); });
const stackRowHeights = () => Array.from(document.querySelectorAll('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow')));

describe('PanelWorkspace compact front tab carry-over (#4754 A)', () => {
  it.each([
    ['compactLayout', {
      stacked: withCompactLayout(FIVE, stackedTrend()),
      tabbed: withCompactLayout(FIVE, tabbedTrend()),
    }],
    ['compactPreset', {
      stacked: withCompactPreset(FIVE, 'stacked', [{ id: 'stacked', layout: stackedTrend() }, { id: 'tabbed', layout: tabbedTrend() }]),
      tabbed: withCompactPreset(FIVE, 'tabbed', [{ id: 'stacked', layout: stackedTrend() }, { id: 'tabbed', layout: tabbedTrend() }]),
    }],
  ])('%s: carries the active tab in both directions while placing the new arrangement as declared', async (_, steps) => {
    await mountSteps(steps, 'stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);

    // Bring `extra` to the front in the second group.
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    // Switch stacked -> tabbed: trend joins left group, extra stays in front of right group.
    await go('tabbed');
    await shows(['overview', 'notes', 'trend'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);

    // Switch back tabbed -> stacked: extra still stays in front of right group; trend is back in its own row.
    await go('stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);
    expect(activeTabs()).toEqual(['overview', 'extra', 'trend']);
  });

  it('carries only active tabs and drops structural edits when the arrangement changes', async () => {
    await mountSteps({
      stacked: withCompactLayout(FIVE, stackedTrend()),
      tabbed: withCompactLayout(FIVE, tabbedTrend()),
    }, 'stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);

    // Move `notes` into the second group and select `extra`.
    await userEvent.click(screen.getByRole('tab', { name: 'notes' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'notes 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'detail 묶음으로 옮기기' }));
    await shows(['overview'], ['detail', 'extra', 'notes'], ['trend']);
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    // Arrangement changes: groups/order match the new declaration, only active tabs carry over.
    await go('tabbed');
    await shows(['overview', 'notes', 'trend'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);
  });

  it('gives the group to another former front panel when the chosen one is absent', async () => {
    await mountSteps({
      withExtra: withCompactLayout(FIVE, stackedTrend()),
      withoutExtra: withCompactLayout(FOUR, branch('row', [50, group('overview', 'notes')], [50, group('detail', 'trend')])),
    }, 'withExtra');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    await go('withoutExtra');
    await shows(['overview', 'notes'], ['detail', 'trend']);
    // `extra` is gone. `trend` was in front of its own row, so it leads the group it joins.
    expect(activeTabs()).toEqual(['overview', 'trend']);
  });

  it('shows the declared first tab when no former front panel is docked in the new group', async () => {
    await mountSteps({
      before: withCompactLayout(['overview', 'detail', 'notes', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      after: withCompactLayout(['overview', 'detail', 'notes'], branch('column',
        [50, group('overview', 'notes')],
        [50, group('detail')],
      )),
      afterTwo: withCompactLayout(['overview', 'detail', 'trend'], branch('column',
        [50, group('overview')],
        [50, group('trend', 'detail')],
      )),
    }, 'before');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });

    // `extra` is absent; neither `trend` nor `detail` was a former front -> declared first (`trend`) shows.
    await go('afterTwo');
    await shows(['overview'], ['trend', 'detail']);
    expect(activeTabs()).toEqual(['overview', 'trend']);
  });

  it('resolves collisions by rule 2: user-chosen front beats declared front, then new group order breaks ties', async () => {
    // Before: group 1 = [overview, notes] (declared first: overview), group 2 = [detail, extra] (declared first: detail).
    // User selects `extra` (user-chosen) while leaving `overview` (declared first) untouched.
    // After: single group [detail, overview, extra, notes] — new declared first is `detail`, `overview` is earlier than `extra`,
    // yet `extra` was user-chosen in the old declaration while `overview` was the old declared first, so `extra` wins.
    await mountSteps({
      before: withCompactLayout(['overview', 'detail', 'notes', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      mergedChosenVsDeclared: withCompactLayout(['overview', 'detail', 'notes', 'extra'], group('detail', 'overview', 'extra', 'notes')),
      mergedBothChosen: withCompactLayout(['overview', 'detail', 'notes', 'extra'], group('detail', 'extra', 'overview', 'notes')),
    }, 'before');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });

    await go('mergedChosenVsDeclared');
    await shows(['detail', 'overview', 'extra', 'notes']);
    expect(activeTabs()).toEqual(['extra']);

    // Now test tie between TWO user-chosen fronts: both `notes` and `extra` chosen; new group order puts `extra` before `notes`.
    await go('before');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    await userEvent.click(screen.getByRole('tab', { name: 'notes' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['notes', 'extra']); });

    await go('mergedBothChosen');
    await shows(['detail', 'extra', 'overview', 'notes']);
    expect(activeTabs()).toEqual(['extra']);
  });

  it('still carries the chosen tab after an arrangement that declares it first', async () => {
    await mountSteps({
      first: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      matchesCarried: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('column',
        [50, group('overview', 'notes')],
        [50, group('extra', 'detail')],
      )),
      reordered: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('notes', 'overview')],
        [50, group('detail', 'extra')],
      )),
    }, 'first');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });

    // `matchesCarried` itself declares `overview` and `extra` first.
    await go('matchesCarried');
    await shows(['overview', 'notes'], ['extra', 'detail']);
    expect(activeTabs()).toEqual(['overview', 'extra']);

    // `reordered` declares `notes` and `detail` first; the person was still reading the other two.
    await go('reordered');
    await shows(['notes', 'overview'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);
  });

  it('ends the compact edit on reset so a later arrangement change stays as declared', async () => {
    await mountSteps({
      first: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      reordered: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('column',
        [50, group('notes', 'overview')],
        [50, group('extra', 'detail')],
      )),
    }, 'first');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });

    await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'detail']); });

    await go('reordered');
    await shows(['notes', 'overview'], ['extra', 'detail']);
    expect(activeTabs()).toEqual(['notes', 'extra']);
  });

  it('keeps an untouched workspace as declared when the compact arrangement changes', async () => {
    await mountSteps({
      first: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      reordered: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('column',
        [50, group('notes', 'overview')],
        [50, group('extra', 'detail')],
      )),
    }, 'first');
    await shows(['overview', 'notes'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'detail']);

    // User never touched the workspace; the new arrangement shows its declared first tabs (`notes`, `extra`).
    await go('reordered');
    await shows(['notes', 'overview'], ['extra', 'detail']);
    expect(activeTabs()).toEqual(['notes', 'extra']);
  });

  it('preserves the front panel instance and own state without remounting across the arrangement change', async () => {
    let mounts = 0;
    function StatefulPanel() {
      const [count, setCount] = useState(() => { mounts += 1; return 0; });
      return <button type="button" onClick={() => { setCount(c => c + 1); }}>{`extra count ${count}`}</button>;
    }
    const withStateful = (layout: PanelWorkspaceLayout): PanelWorkspaceProps => ({
      ...withCompactLayout(FIVE, layout),
      panels: FIVE.map(id => id === 'extra'
        ? { id, title: text(id), render: () => <StatefulPanel /> }
        : { id, ...role(id), ...(id === 'overview' && { primary: true }) }),
    });
    await mountSteps({
      stacked: withStateful(stackedTrend()),
      tabbed: withStateful(tabbedTrend()),
    }, 'stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    const counter = await screen.findByRole('button', { name: 'extra count 0' });
    await userEvent.click(counter);
    expect(screen.getByRole('button', { name: 'extra count 1' })).toBeInTheDocument();
    const mountsBefore = mounts;

    // Switch stacked -> tabbed -> stacked: `extra` stays in front, keeps count 1, never remounts.
    await go('tabbed');
    await shows(['overview', 'notes', 'trend'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);
    expect(screen.getByRole('button', { name: 'extra count 1' })).toBeInTheDocument();
    expect(mounts).toBe(mountsBefore);

    await go('stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);
    expect(activeTabs()).toEqual(['overview', 'extra', 'trend']);
    expect(screen.getByRole('button', { name: 'extra count 1' })).toBeInTheDocument();
    expect(mounts).toBe(mountsBefore);
  });

  it('restores the stored arrangement untouched when widened and never writes to storage', async () => {
    const { writes } = await mountSteps({
      stacked: withCompactLayout(FIVE, stackedTrend()),
      tabbed: withCompactLayout(FIVE, tabbedTrend()),
    }, 'stacked');
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await go('tabbed');
    await shows(['overview', 'notes', 'trend'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);

    // Widen above compactBelow: stored layout (single group `base`) returns untouched, and storage was never written.
    act(() => { observer.resize(1200, 700); });
    await shows(['overview', 'detail', 'notes', 'trend', 'extra']);
    expect(activeTabs()).toEqual(['overview']);
    expect(writes).toEqual([]);
  });

  it('lets a revealRequest arriving with the new declaration win over the carried front tab', async () => {
    const storage = memoryStorage();
    function Menu() {
      const [tabbed, setTabbed] = useState(false);
      const [reveal, setReveal] = useState<PanelWorkspaceProps['revealRequest']>(null);
      return <I18nProvider>
        <button type="button" onClick={() => {
          setTabbed(true);
          setReveal({ panelId: 'detail', seq: 1 });
        }}>switch and reveal detail</button>
        <PanelWorkspace
          {...withCompactLayout(FIVE, tabbed ? tabbedTrend() : stackedTrend())}
          revealRequest={reveal}
          persistence={{ key: 'compact-front-reveal', storage }}
        />
      </I18nProvider>;
    }
    render(<Menu />);
    await screen.findByRole('tab', { name: 'overview' });
    act(() => { observer.resize(700, 700); });
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    // Switch arrangement AND reveal `detail` in the same update: `detail` wins over carried `extra`.
    await userEvent.click(screen.getByRole('button', { name: 'switch and reveal detail' }));
    await shows(['overview', 'notes', 'trend'], ['detail', 'extra']);
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'detail']); });
  });
});

describe('PanelWorkspace compact front tab survival across tab switches (#4754 B)', () => {
  const menu = (id: string) => ({
    id, path: `/mars/${id}`, pageKeys: [], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const }, pageType: 'analysis' as const,
    features: { export: false, savedView: true, annotate: false, compare: false, board: true },
  });
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'first' })],
    groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [{ ...menu('first'), primary: true }, menu('second')],
  });
  const sessionA = testSession(['platform:view']);
  const sessionB = testSession(['platform:view'], { user: { id: 'other-user', name: 'Other' } });
  const HOPS = 6;
  const settle = (move: () => void) => act(async () => {
    move();
    for (let i = 0; i < HOPS; i += 1) await new Promise(done => setTimeout(done, 0));
  });

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    sessionStorage.setItem(`platform:tab:${sessionA.user.id}`, 'a');
    window.history.replaceState(null, '', '/mars/first?v=1');
    observer.resize(700, 700);
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('shows the chosen tab at the first commit on return to the same tab and mounts the panel body once', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let extraMounts = 0;
    function TrackedExtra() {
      useState(() => { extraMounts += 1; return 0; });
      return <span>extra-body</span>;
    }
    const workspaceProps = (): PanelWorkspaceProps => ({
      ...withCompactLayout(FIVE, stackedTrend()),
      panels: FIVE.map(id => id === 'extra'
        ? { id, title: text(id), render: () => <TrackedExtra /> }
        : { id, ...role(id), ...(id === 'overview' && { primary: true }) }),
    });
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other screen</div>;
      return <PanelWorkspace key={tabs.screenKey} {...workspaceProps()} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});
    await shows(['overview', 'notes'], ['detail', 'extra'], ['trend']);
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    // Switch to another main tab (unmounts PanelWorkspace).
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    expect(screen.getByText('other screen')).toBeInTheDocument();

    // Reset mount counter right before returning to tab `a`.
    extraMounts = 0;
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });

    // First commit already has `extra` active, and its body mounted exactly once.
    expect(activeTabs()).toEqual(['overview', 'extra', 'trend']);
    expect(extraMounts).toBe(1);
  });

  it('shows the declared first tab in another tab or another session', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return null;
      return <PanelWorkspace key={tabs.screenKey} {...withCompactLayout(FIVE, stackedTrend())} />;
    }
    const renderApp = (currentSession: Session) => <I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => currentSession })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>;

    const view = render(renderApp(sessionA));
    await settle(() => {});
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    // Another tab of the same menu starts at the declared first tab (`detail`).
    await settle(() => { tabs.activate('b', '/mars/first?v=1', []); });
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);

    // Return to tab `a` still has `extra`.
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(activeTabs()).toEqual(['overview', 'extra', 'trend']);

    // Another session starts at the declared first tab (`detail`).
    sessionStorage.setItem(`platform:tab:${sessionB.user.id}`, 'a');
    view.rerender(renderApp(sessionB));
    await settle(() => {});
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);
  });

  it('falls back to the declared first tab when the kept panel is absent on return', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let dropExtra = false;
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other</div>;
      const props = dropExtra
        ? withCompactLayout(['overview', 'detail', 'notes', 'trend'], branch('row', [50, group('overview', 'notes')], [50, group('trend', 'detail')]))
        : withCompactLayout(['overview', 'detail', 'notes', 'extra'], branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')]));
      return <PanelWorkspace key={tabs.screenKey} {...props} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });

    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    dropExtra = true;
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(activeTabs()).toEqual(['overview', 'trend']);
  });

  it('ends the kept front on reset and on widening', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other</div>;
      return <PanelWorkspace key={tabs.screenKey} {...withCompactLayout(FIVE, stackedTrend())} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});

    // 1. Reset ends it.
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });
    await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'detail', 'trend']); });
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);

    // 2. Widening ends it.
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });
    act(() => { observer.resize(1200, 700); });
    await shows(['overview', 'detail', 'notes', 'trend', 'extra']);
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    observer.resize(700, 700);
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(activeTabs()).toEqual(['overview', 'detail', 'trend']);
  });

  it('lets revealRequest win over the kept front on return', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let reveal: PanelWorkspaceProps['revealRequest'] = null;
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other</div>;
      return <PanelWorkspace key={tabs.screenKey} {...withCompactLayout(FIVE, stackedTrend())} revealRequest={reveal} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});
    await userEvent.click(await screen.findByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    let handled = 0;
    reveal = { panelId: 'detail', seq: 1, onHandled: () => { handled += 1; } };
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    expect(handled).toBe(1);
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'detail', 'trend']); });
  });

  it('C1: ends the old Scope compact edit in the same render without writing it to the new Scope', async () => {
    const scopedSession = testSession(['platform:view'], {
      scopes: [
        { id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 },
        { id: 'MEM2', label: 'MEM2', grantedRooms: 1, totalRooms: 1 },
      ],
    });
    const scopedMenu = (id: string) => ({
      ...menu(id),
      requiresScope: true,
      context: { ...noContext, scope: 'required' as const, time: 'apply' as const },
    });
    const scopedRegistry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'first' })],
      groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [{ ...scopedMenu('first'), primary: true }, scopedMenu('second')],
    });
    const besideFirst: PaneScreen = { menuId: 'first', params: {}, query: '?v=1&scopeId=MEM' };
    const owner = JSON.stringify([window.location.origin + '/', scopedSession.user.id]);
    window.history.replaceState({
      apIdx: 0, apSeg: 's',
      apTab: { v: 1, owner, tab: 'a', side: [besideFirst] },
    }, '', '/mars/first?v=1&scopeId=MEM');

    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let mainHost: ReturnType<typeof useHostPlatform>;
    function MainScreen() {
      mainHost = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (mainHost.route?.menu.id !== 'first') return <div>other</div>;
      return <div data-test-main>
        <PanelWorkspace key={tabs.screenKey} {...withCompactLayout(FIVE, stackedTrend())} />
      </div>;
    }
    function SideScreen() {
      const sideHost = useHostPlatform();
      const sideTabs = useMainTabOptional()!;
      if (sideHost.route?.menu.id !== 'first') return null;
      return <div data-test-side>
        <PanelWorkspace key={sideTabs.screenKey} {...withCompactLayout(FIVE, stackedTrend())} />
      </div>;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => scopedSession })} registry={scopedRegistry} mainTabs>
        <MainScreen />
        <SideScreenProvider side="side" onLeave={() => {}}><SideScreen /></SideScreenProvider>
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});

    const activeIn = (selector: string) => Array.from(
      document.querySelectorAll<HTMLElement>(`${selector} [role="tab"][aria-selected="true"]`),
      el => el.textContent?.trim() ?? '',
    );

    // Choose `extra` in both main (Scope MEM) and side (Scope MEM).
    const mainBox = document.querySelector<HTMLElement>('[data-test-main]')!;
    const sideBox = document.querySelector<HTMLElement>('[data-test-side]')!;
    await userEvent.click(await within(mainBox).findByRole('tab', { name: 'extra' }));
    await userEvent.click(await within(sideBox).findByRole('tab', { name: 'extra' }));
    await waitFor(() => {
      expect(activeIn('[data-test-main]')).toEqual(['overview', 'extra', 'trend']);
      expect(activeIn('[data-test-side]')).toEqual(['overview', 'extra', 'trend']);
    });

    // Change main global Scope MEM -> MEM2 while keeping the same mounted PanelWorkspace instance (`persistenceScope` omitted).
    await settle(() => { mainHost.setGlobal({ scopeId: 'MEM2' }); });
    expect(activeIn('[data-test-main]')).toEqual(['overview', 'detail', 'trend']);
    expect(activeIn('[data-test-side]')).toEqual(['overview', 'extra', 'trend']);

    // Switch to another main tab and return: Scope MEM2 must still start at `detail`, while side (Scope MEM) keeps `extra`.
    await settle(() => { tabs.activate('b', '/mars/second?v=1&scopeId=MEM2', []); });
    await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM2', [{ id: 'side', screen: besideFirst }]); });
    expect(activeIn('[data-test-main]')).toEqual(['overview', 'detail', 'trend']);
    expect(activeIn('[data-test-side]')).toEqual(['overview', 'extra', 'trend']);

    // Return main to Scope MEM: leaving MEM ended it, so MEM also starts at `detail`.
    await settle(() => { mainHost.setGlobal({ scopeId: 'MEM' }); });
    expect(activeIn('[data-test-main]')).toEqual(['overview', 'detail', 'trend']);
  });

  it('C2: commits the compact arrangement with the kept front tab on the very first commit on return', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    const firstCommitTabs: string[][] = [];
    let recordFirstCommit = false;
    function TrackedExtra() {
      useLayoutEffect(() => {
        if (recordFirstCommit) firstCommitTabs.push(activeTabs());
      }, []);
      return <span>extra-body</span>;
    }
    const workspaceProps = (): PanelWorkspaceProps => ({
      ...withCompactLayout(FIVE, stackedTrend()),
      panels: FIVE.map(id => id === 'extra'
        ? { id, title: text(id), render: () => <TrackedExtra /> }
        : { id, ...role(id), ...(id === 'overview' && { primary: true }) }),
    });
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other screen</div>;
      return <PanelWorkspace key={tabs.screenKey} {...workspaceProps()} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});

    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra', 'trend']); });

    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    recordFirstCommit = true;
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });

    // The panel's own layout effect runs during the very first commit, before WorkspaceBody's width layout effect.
    expect(firstCommitTabs).toEqual([['overview', 'extra', 'trend']]);
  });

  it('C3: preserves chosen priority across an arrangement declaring it first and a main tab switch before merging', async () => {
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    let step: 'a' | 'b' | 'c' = 'a';
    const layouts: Record<'a' | 'b' | 'c', PanelWorkspaceLayout> = {
      a: branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')]),
      b: branch('column', [50, group('overview', 'notes')], [50, group('extra', 'detail')]),
      c: group('overview', 'extra', 'detail', 'notes'),
    };
    let rerenderStep: (() => void) | null = null;
    function Screen() {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      const [, bump] = useState(0);
      rerenderStep = () => { bump(n => n + 1); };
      if (route?.menu.id !== 'first') return <div>other</div>;
      return <PanelWorkspace key={tabs.screenKey} {...withCompactLayout(['overview', 'notes', 'detail', 'extra'], layouts[step])} />;
    }
    render(<I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Screen />
      </PlatformProvider>
    </I18nProvider>);
    await settle(() => {});

    // 1. Direct: choose `extra` on A -> switch to B (declares `extra` first) -> merge into C (`overview` before `extra`).
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });
    act(() => { step = 'b'; rerenderStep?.(); });
    await shows(['overview', 'notes'], ['extra', 'detail']);
    expect(activeTabs()).toEqual(['overview', 'extra']);
    act(() => { step = 'c'; rerenderStep?.(); });
    await shows(['overview', 'extra', 'detail', 'notes']);
    expect(activeTabs()).toEqual(['extra']);

    // 2. With a main tab switch in the middle while on B:
    act(() => { step = 'a'; rerenderStep?.(); });
    await shows(['overview', 'notes'], ['detail', 'extra']);
    // `extra` is still carried from C; click `detail` then `extra` so we start cleanly from A with `extra` chosen.
    await userEvent.click(screen.getByRole('tab', { name: 'detail' }));
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    act(() => { step = 'b'; rerenderStep?.(); });
    await shows(['overview', 'notes'], ['extra', 'detail']);
    await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
    await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
    await shows(['overview', 'notes'], ['extra', 'detail']);
    act(() => { step = 'c'; rerenderStep?.(); });
    await shows(['overview', 'extra', 'detail', 'notes']);
    expect(activeTabs()).toEqual(['extra']);
  });

  it.each([false, true])('C11: a remembered front at zero width matches a direct wide opening (declaration changes: %s)', async changeMinimum => {
    const ids = ['overview', 'notes', 'detail', 'extra'];
    const stack = branch('column', [75, group('overview', 'notes')], [25, group('detail', 'extra')]);
    const compact = group(...ids);
    const props = withCompactLayout(ids, compact, {
      presets: [{ id: 'base', label: text('Base'), layout: stack }],
    });
    const key = workspaceStorageKeys(sessionA.user.id, 'first', props.persistKey).current;
    const adapter = testAdapter({ session: () => sessionA });
    let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
    function Screen({ minimum }: { minimum: number }) {
      const { route } = useHostPlatform();
      tabs = useMainTabOptional()!;
      if (route?.menu.id !== 'first') return <div>other screen</div>;
      const panels = props.panels.map(panel => panel.id === 'detail' ? { ...panel, minHeight: minimum } : panel);
      return <PanelWorkspace key={tabs.screenKey} {...props} panels={panels} />;
    }
    function App({ useNewMinimum }: { useNewMinimum: boolean }) {
      const [minimum, setMinimum] = useState(useNewMinimum ? 170 : 160);
      useLayoutEffect(() => { if (useNewMinimum) setMinimum(170); }, [useNewMinimum]);
      return <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} mainTabs>
          <Screen minimum={minimum} />
        </PlatformProvider>
      </I18nProvider>;
    }
    async function open(returnToTab: boolean) {
      window.history.replaceState(null, '', '/mars/first?v=1');
      sessionStorage.setItem(`platform:tab:${sessionA.user.id}`, 'a');
      const storage = memoryStorage();
      vi.stubGlobal('localStorage', storage);
      storage.setItem(key, JSON.stringify({
        version: 2, preset: 'base', layout: {
          mode: 'stack', rows: [
            { node: { ...group('overview', 'notes'), active: 'overview' }, px: 302 },
            { node: { ...group('detail', 'extra'), active: 'detail' } },
          ],
        },
      }));
      const setItem = vi.spyOn(storage, 'setItem');
      const writes = () => setItem.mock.calls.filter(([writtenKey]) => writtenKey === key).map(([, value]) => value);

      vi.stubGlobal('innerHeight', returnToTab ? 420 : 908);
      observer.resize(returnToTab ? 700 : 1200, returnToTab ? 420 : 908);
      const view = render(<App useNewMinimum={!returnToTab && changeMinimum} />);
      try {
        await settle(() => {});
        if (returnToTab) {
          await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
          expect(activeTabs()).toEqual(['extra']);
          await settle(() => { tabs.activate('b', '/mars/second?v=1', []); });
          expect(screen.getByText('other screen')).toBeInTheDocument();
          observer.resize(0, 420);
          await settle(() => { tabs.activate('a', '/mars/first?v=1', []); });
          expect(activeTabs()).toEqual(['extra']);
          expect(stackRowHeights()).toEqual([]);
          expect(writes()).toEqual([]);
          act(() => {
            vi.stubGlobal('innerHeight', 908);
            fireEvent(window, new Event('resize'));
            observer.resize(1200, 908);
            view.rerender(<App useNewMinimum={changeMinimum} />);
          });
        }
        await waitFor(() => { expect(stackRowHeights()).toHaveLength(2); });
        const heights = stackRowHeights();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        act(() => vi.advanceTimersByTime(300));
        expect(writes()).toEqual([]);
        fireEvent.keyDown(screen.getByRole('tab', { name: 'notes' }), { key: 'Enter' });
        act(() => vi.advanceTimersByTime(300));
        expect(writes()).toHaveLength(1);
        return { heights, writes: writes() };
      } finally {
        view.unmount();
        vi.useRealTimers();
        setItem.mockRestore();
      }
    }
    const direct = await open(false);
    expect(direct.heights).toEqual([302, 215]);
    expect(await open(true)).toEqual(direct);
  });
});

describe('PanelWorkspace compact reset and width-0 reveal (#4754 C5/C6)', () => {
  it('C5: ends remembered front tabs on reset even when the stored wide layout hides a panel, and remembers a tab chosen after reset', async () => {
    const storage = memoryStorage();
    function Menu() {
      const [step, setStep] = useState<'a' | 'b' | 'c'>('a');
      const layouts: Record<'a' | 'b' | 'c', PanelWorkspaceLayout> = {
        a: branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')]),
        b: branch('column', [50, group('notes', 'overview')], [50, group('extra', 'detail')]),
        c: group('detail', 'overview', 'notes', 'extra'),
      };
      return <I18nProvider>
        {(['a', 'b', 'c'] as const).map(id => <button key={id} onClick={() => { setStep(id); }}>{`step ${id}`}</button>)}
        <PanelWorkspace
          {...withCompactLayout(['overview', 'notes', 'detail', 'extra'], layouts[step])}
          persistence={{ key: 'compact-reset-hidden', storage }}
        />
      </I18nProvider>;
    }
    render(<Menu />);
    await screen.findByRole('tab', { name: 'overview' });

    // Wide mode: hide `extra` so the stored arrangement hides a panel.
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'extra 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
    await waitFor(() => { expect(screen.queryByRole('tab', { name: 'extra' })).toBeNull(); });

    // Enter narrow mode (`extra` is still hidden by projection from stored).
    act(() => { observer.resize(700, 700); });
    await shows(['overview', 'notes'], ['detail']);

    // Click «기본 배치»: restores `extra` in the temporary arrangement AND must end front-tab memory.
    await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await shows(['overview', 'notes'], ['detail', 'extra']);

    // Switch to B (`notes` declared first in group 1; `extra` is still hidden in `stored`): must NOT carry `overview` from before reset.
    await go('b');
    await shows(['notes', 'overview'], ['detail']);
    expect(activeTabs()).toEqual(['notes', 'detail']);

    // Choosing a tab after reset is remembered again.
    await userEvent.click(screen.getByRole('tab', { name: 'overview' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'detail']); });
    await go('c');
    await shows(['detail', 'overview', 'notes']);
    expect(activeTabs()).toEqual(['overview']);
  });

  it.each([
    ['wide', 1200, ['extra']],
    ['narrow', 700, ['overview', 'extra', 'trend']],
  ] as const)('C6: ignores width 0 and applies pending revealRequest once the real %s width is known', async (_, realWidth, expectedActive) => {
    observer.resize(0, 700);
    let handled = 0;
    const storage = memoryStorage();
    render(<I18nProvider>
      <PanelWorkspace
        {...withCompactLayout(FIVE, stackedTrend())}
        revealRequest={{ panelId: 'extra', seq: 1, onHandled: () => { handled += 1; } }}
        persistence={{ key: `compact-width-zero-${realWidth}`, storage }}
      />
    </I18nProvider>);
    await screen.findByRole('tab', { name: 'overview' });

    // Observer fires with width 0, positive height: width is still unknown, reveal must NOT be consumed.
    act(() => { observer.resize(0, 700); });
    await act(async () => { await new Promise(done => setTimeout(done, 0)); });
    expect(handled).toBe(0);

    // Real width arrives: reveal is applied once in the real layout.
    act(() => { observer.resize(realWidth, 700); });
    await waitFor(() => { expect(handled).toBe(1); });
    await waitFor(() => { expect(activeTabs()).toEqual(expectedActive); });
  });

  it('C6: answers revealRequest immediately when there is no compact arrangement even at width 0', async () => {
    observer.resize(0, 700);
    let handled = 0;
    const storage = memoryStorage();
    render(<I18nProvider>
      <PanelWorkspace
        persistKey="no-compact-reveal"
        label={text('No Compact')}
        initialPreset="base"
        panels={FIVE.map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) }))}
        presets={[{ id: 'base', label: text('Base'), layout: group(...FIVE) }]}
        revealRequest={{ panelId: 'extra', seq: 1, onHandled: () => { handled += 1; } }}
        persistence={{ key: 'no-compact-width-zero', storage }}
      />
    </I18nProvider>);
    await screen.findByRole('tab', { name: 'overview' });
    await waitFor(() => { expect(handled).toBe(1); });
    await waitFor(() => { expect(activeTabs()).toEqual(['extra']); });
  });
});

describe('PanelWorkspace compact front chosen commands and width-0 row settling (#4754 C10/C11)', () => {
  it('C10: keeps priority for a tab brought back to the front via pinOpen («고정해서 펼치기»)', async () => {
    await mountSteps({
      twoGroups: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      ), { edges: ['left'] }),
      oneGroup: withCompactLayout(['overview', 'notes', 'detail', 'extra'], group('overview', 'extra', 'detail', 'notes'), { edges: ['left'] }),
    }, 'twoGroups');
    await shows(['overview', 'notes'], ['detail', 'extra']);

    // Choose `extra`, collapse it to the left edge, peek it from the chip, then pin it open.
    await userEvent.click(screen.getByRole('tab', { name: 'extra' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['overview', 'extra']); });
    await userEvent.click(screen.getAllByRole('button', { name: 'extra 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: '왼쪽으로 접기' }));
    await shows(['overview', 'notes'], ['detail']);

    await userEvent.click(screen.getByRole('button', { name: 'extra' }));
    await userEvent.click(await screen.findByRole('button', { name: '고정해서 펼치기' }));
    await shows(['overview', 'notes'], ['detail', 'extra']);
    expect(activeTabs()).toEqual(['overview', 'extra']);

    // Declare one group `[overview, extra, detail, notes]`: `extra` (pinned open by the user) beats `overview` (declared first).
    await go('oneGroup');
    await shows(['overview', 'extra', 'detail', 'notes']);
    expect(activeTabs()).toEqual(['extra']);
  });

  it('C10: counts a moved tab that becomes front, and does not count a panel that only becomes front because the previous front moved away', async () => {
    await mountSteps({
      twoGroups: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      oneGroup: withCompactLayout(['overview', 'notes', 'detail', 'extra'], group('extra', 'overview', 'detail', 'notes')),
    }, 'twoGroups');
    await shows(['overview', 'notes'], ['detail', 'extra']);

    // Move `detail` (currently active by declaration, never clicked) into `overview`'s group.
    // `detail` becomes front by move; `extra` becomes front of group 2 only because `detail` moved away.
    await userEvent.click(screen.getAllByRole('button', { name: 'detail 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'overview 묶음으로 옮기기' }));
    await shows(['overview', 'notes', 'detail'], ['extra']);
    expect(activeTabs()).toEqual(['detail', 'extra']);

    // Merge into `[extra, overview, detail, notes]`: `detail` (moved to front) beats `extra` (exposed by move-away).
    await go('oneGroup');
    await shows(['extra', 'overview', 'detail', 'notes']);
    expect(activeTabs()).toEqual(['detail']);
  });

  it('C10: does not count a panel that only becomes front because the front panel was hidden', async () => {
    await mountSteps({
      twoGroups: withCompactLayout(['overview', 'notes', 'detail', 'extra'], branch('row',
        [50, group('overview', 'notes')],
        [50, group('detail', 'extra')],
      )),
      oneGroup: withCompactLayout(['overview', 'notes', 'detail', 'extra'], group('extra', 'overview', 'notes', 'detail')),
    }, 'twoGroups');
    await shows(['overview', 'notes'], ['detail', 'extra']);

    // Choose `notes`, then hide `detail` so `extra` becomes front only because `detail` was hidden.
    await userEvent.click(screen.getByRole('tab', { name: 'notes' }));
    await waitFor(() => { expect(activeTabs()).toEqual(['notes', 'detail']); });
    await userEvent.click(screen.getAllByRole('button', { name: 'detail 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
    await shows(['overview', 'notes'], ['extra']);
    expect(activeTabs()).toEqual(['notes', 'extra']);

    // Merge into `[extra, overview, notes, detail]`: `notes` (user-chosen) beats `extra` (exposed by hide).
    await go('oneGroup');
    await shows(['extra', 'overview', 'notes', 'detail']);
    expect(activeTabs()).toEqual(['notes']);
  });

  it('C11: does not measure or settle waiting stack rows at width 0 when a compact arrangement is declared and first width is 700', async () => {
    observer.resize(0, 700);
    vi.stubGlobal('innerHeight', 700);
    const storage = memoryStorage();
    const writes: string[] = [];
    const trackedStorage = {
      getItem: (key: string) => storage.getItem(key),
      setItem: (key: string, value: string) => { writes.push(value); storage.setItem(key, value); },
      removeItem: (key: string) => { storage.removeItem(key); },
    };
    const stackLayout = branch('column', [40, group('overview', 'notes')], [60, group('detail', 'extra')]);
    const spec = {
      panelIds: ['overview', 'notes', 'detail', 'extra'],
      primaryId: 'overview',
      initialPreset: 'base',
      presets: [{ id: 'base', layout: stackLayout }],
    };
    seedWorkspacePreference(spec, { mode: 'stack' }, { key: 'c11-narrow', storage });

    render(<I18nProvider>
      <PanelWorkspace
        persistKey="c11-narrow"
        label={text('C11 Narrow')}
        initialPreset="base"
        panels={['overview', 'notes', 'detail', 'extra'].map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) }))}
        presets={[{ id: 'base', label: text('Base'), layout: stackLayout }]}
        compactLayout={branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')])}
        persistence={{ key: 'c11-narrow', storage: trackedStorage }}
      />
    </I18nProvider>);
    await screen.findByRole('tab', { name: 'overview' });

    // Width 0 with positive visible height: nothing measured, no waiting rows settled or stored.
    act(() => { observer.resize(0, 700); });
    await act(async () => { await new Promise(done => setTimeout(done, 0)); });
    expect(writes).toEqual([]);
    expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(0);

    // First positive width is 700 (narrow): still nothing measured or stored.
    act(() => { observer.resize(700, 700); });
    await shows(['overview', 'notes'], ['detail', 'extra']);
    expect(writes).toEqual([]);
    expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(0);
  });

  it('C11: settles waiting stack rows once when first positive width is 1200, matching a direct mount at 1200', async () => {
    const stackLayout = branch('column', [40, group('overview', 'notes')], [60, group('detail', 'extra')]);
    const spec = {
      panelIds: ['overview', 'notes', 'detail', 'extra'],
      primaryId: 'overview',
      initialPreset: 'base',
      presets: [{ id: 'base', layout: stackLayout }],
    };
    const rowHeights = () => [...document.querySelectorAll('[data-dock-row-separator]')].map(sash => Number(sash.getAttribute('aria-valuenow')));

    // Baseline: mounted directly at 1200 x 700.
    observer.resize(1200, 700);
    vi.stubGlobal('innerHeight', 700);
    const baseStorage = memoryStorage();
    seedWorkspacePreference(spec, { mode: 'stack' }, { key: 'c11-base', storage: baseStorage });
    const baseView = render(<I18nProvider>
      <PanelWorkspace
        persistKey="c11-base"
        label={text('C11 Base')}
        initialPreset="base"
        panels={['overview', 'notes', 'detail', 'extra'].map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) }))}
        presets={[{ id: 'base', label: text('Base'), layout: stackLayout }]}
        compactLayout={branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')])}
        persistence={{ key: 'c11-base', storage: baseStorage }}
      />
    </I18nProvider>);
    await waitFor(() => expect(rowHeights()).toHaveLength(2));
    const expectedHeights = rowHeights();
    baseView.unmount();

    // Test: mounted at width 0 with innerHeight 400 (must NOT settle), then innerHeight 700 + first positive width 1200.
    observer.resize(0, 400);
    vi.stubGlobal('innerHeight', 400);
    const storage = memoryStorage();
    seedWorkspacePreference(spec, { mode: 'stack' }, { key: 'c11-wide', storage });
    render(<I18nProvider>
      <PanelWorkspace
        persistKey="c11-wide"
        label={text('C11 Wide')}
        initialPreset="base"
        panels={['overview', 'notes', 'detail', 'extra'].map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }) }))}
        presets={[{ id: 'base', label: text('Base'), layout: stackLayout }]}
        compactLayout={branch('row', [50, group('overview', 'notes')], [50, group('detail', 'extra')])}
        persistence={{ key: 'c11-wide', storage }}
      />
    </I18nProvider>);
    await screen.findByRole('tab', { name: 'overview' });
    act(() => { observer.resize(0, 400); });
    await act(async () => { await new Promise(done => setTimeout(done, 0)); });
    expect(rowHeights()).toEqual([]);

    // First positive width arrives at 1200 with innerHeight 700: settles once to the 1200 x 700 heights.
    vi.stubGlobal('innerHeight', 700);
    fireEvent(window, new Event('resize'));
    act(() => { observer.resize(1200, 700); });
    await waitFor(() => expect(rowHeights()).toEqual(expectedHeights));
  });

  it('C11: switches from Fit to Stack at width zero and sizes rows from the first wide viewport', async () => {
    // The observer has no height. Only the mode command's synchronous dock read sees the provisional height.
    observer.resize(0, 0);
    const ids = ['overview', 'notes', 'detail', 'extra'];
    const stack = branch('column', [75, group('overview', 'notes')], [25, group('detail', 'extra')]);
    render(<I18nProvider>
      <PanelWorkspace {...withCompactLayout(ids, group(...ids), {
        initialMode: 'fit',
        stackPreset: 'stack',
        presets: [{ id: 'base', label: text('Base'), layout: group(...ids) }, { id: 'stack', label: text('Stack'), layout: stack }],
      })} />
    </I18nProvider>);
    await screen.findByRole('tab', { name: 'overview' });
    const dock = document.querySelector<HTMLElement>('[data-workspace-dock]')!;
    const rect = vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 420));
    try {
      await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));
      expect(stackRowHeights()).toEqual([]);
    } finally {
      rect.mockRestore();
    }
    act(() => {
      vi.stubGlobal('innerHeight', 908);
      fireEvent(window, new Event('resize'));
      observer.resize(1200, 908);
    });
    expect(stackRowHeights()).toEqual([645, 215]);
  });
});
