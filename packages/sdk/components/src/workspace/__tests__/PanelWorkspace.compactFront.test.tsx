// #4754 Part A: when a compact arrangement changes (`sameArrangement` is false), the new arrangement is placed
// as declared and only the active tab of each former group carries over (rule 1-4).
import { useState } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { groupId, spaceId, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeTabs, groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';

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
});
