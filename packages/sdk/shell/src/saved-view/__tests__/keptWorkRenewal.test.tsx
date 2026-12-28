// Shell-integrated verification for #4746 PR B:
// - §4 State row 8: rendered overwrite confirmation dialog shows the names of the panels that would go.
// - §4 Event row 7 / Scope gate: behind the real RouteOutlet + PlatformPage Scope gate, nothing is read, drawn or named while Scope is pending or refused.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineEndpoint, type MenuViewPanels, type PanelDeclaration, type PanelInstance, type ScopeCheck, type SelectionResolveResult } from '@ap/contracts';
import { panelSlots, PlatformPage, useWorkspacePanels, type WorkspacePanels } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional, useSavedViews, type SavedViews } from '@ap/kernel/host';
import { testAdapter, testSavedView as viewOf, ToastProbe } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { GROUPS, L1, baseSupport, holdableStore, menu, period, pick, prepareScreen, registry, resetScreen, selector, session, settle } from './test-support';

beforeEach(prepareScreen);
afterEach(resetScreen);

const RULES = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'pinned', depth: 'held' },
  pins: 'pins',
  panels: {
    bars: {},
    pareto: {},
    table: { beside: 'table-held', inputs: { eq: { dimension: 'equipmentId', shape: 'set' } } },
  },
});

const DECLARED_PANELS: PanelDeclaration[] = [
  { id: 'bars', title: { ko: '막대 차트', en: 'Bars' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'pareto', title: { ko: '파레토 차트', en: 'Pareto' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'table', title: { ko: '설비 표', en: 'Equipment table' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
];

const plain = (id: string, panel = id): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const madeChart = (id: string): PanelInstance => ({
  id,
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field: 'quantity' }] } },
  inputs: [],
  outputs: [],
});

const support = { ...baseSupport, pageKeys: ['pins', 'eq'] };

describe('#4746 PR B shell verification (state row 8 & real Scope gate)', () => {
  it('state row 8: rendered overwrite confirmation dialog names the panels that would be removed from V', async () => {
    const user = userEvent.setup();
    const viewV = viewOf({
      ...L1,
      id: 'v',
      name: '뷰 V',
      panels: { version: 1, instances: [plain('bars'), plain('pareto')] } satisfies MenuViewPanels,
      savedScopeId: 'MEM',
    } as never);
    const viewW = viewOf({
      ...L1,
      id: 'w',
      name: '뷰 W',
      panels: { version: 1, instances: [plain('bars')] } satisfies MenuViewPanels,
      savedScopeId: 'MEM',
    } as never);
    const { store } = holdableStore([viewV, viewW]);
    store.groups = GROUPS;

    let panels!: WorkspacePanels<undefined>;
    let platform!: ReturnType<typeof useHostPlatform>;
    let tabs!: ReturnType<typeof useMainTabOptional>;
    let views!: SavedViews;

    function TabsProbe() {
      tabs = useMainTabOptional();
      return null;
    }

    function DemoScreen() {
      platform = useHostPlatform();
      views = useSavedViews();
      panels = useWorkspacePanels(RULES, { depth: 2 });
      return <div data-testid="demo-screen">{panels.open.map(p => p.slot).join(',')}</div>;
    }

    const menus = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [
        menu('home', '/', {
          component: DemoScreen,
          savedViews: undefined,
          savedViewSupport: support,
          pageKeys: ['pins', 'eq'],
          repeatedPageKeys: ['pins', 'eq'],
          panels: DECLARED_PANELS,
          query: { mode: 'apply', autoApplyDefault: true },
        }),
        menu('other', '/other', {
          component: () => <div data-testid="other-screen">other</div>,
          primary: false,
          requiresScope: false,
          savedViews: undefined,
          query: undefined,
          features: { export: false, savedView: false, annotate: false, compare: false },
        }),
      ],
    });

    const listeners = new Set<() => void>();
    let snapshot = session;
    const renew = async () => act(async () => {
      snapshot = { ...snapshot };
      listeners.forEach(listener => listener());
    });
    const adapter = testAdapter({
      session: () => snapshot,
      subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    });

    const homeUrl = `/?scopeId=MEM&${period}&roomNames=PHOTO`;
    sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
    window.history.replaceState(null, '', homeUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={menus} adapter={adapter} savedViews={store} mainTabs>
          <TabsProbe />
          <GlobalContextBar />
          <RouteOutlet />
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );

    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    act(() => { tabs!.setSeveral(true); });

    // Open W and add Mine chart.
    await user.click(selector());
    await pick(user, '뷰 W');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 뷰 W'));
    act(() => { panels.addChart(madeChart('chart-mine')); });

    // Switch to tab B, change tab A's selected view to V, renew session, and return to tab A.
    await act(async () => { tabs!.open('b', '/other'); });
    expect(await screen.findByTestId('other-screen')).toBeVisible();
    expect(tabs?.tab).toBe('b');
    sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'home', 'a'])}`, 'v');
    await renew();
    await settle();
    await act(async () => { tabs!.activate('a', homeUrl); });
    expect(await screen.findByTestId('demo-screen')).toHaveTextContent('saved-instance-chart-mine');
    expect(tabs?.tab).toBe('a');
    await waitFor(() => expect(views.status).toBe('ready'));
    await waitFor(() => expect(views.selected?.view.id).toBe('v'));

    // Open the real SavedViewControl save menu -> overwrite -> confirmation dialog names '파레토 차트' (the panel that would go from V).
    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/파레토 차트/)).toBeVisible();
    expect(within(dialog).getByText(/뷰 V/)).toBeVisible();
    expect(within(dialog).queryByText(/막대 차트/)).toBeNull();
  });

  it.each([false, true])('Scope gate behind real RouteOutlet + PlatformPage retains work without drawing or reading it (costly chart: %s)', async costly => {
    const { store } = holdableStore([]);
    let panels: WorkspacePanels<undefined> | null = null;
    let platform!: ReturnType<typeof useHostPlatform>;
    const dataReads: unknown[] = [];
    const resolveCalls: string[][] = [];
    const dataEndpoint = defineEndpoint<{ ids: string[] }, unknown>({
      id: 'test.workspace', menuId: 'home', permission: 'platform:view', requiresScope: true,
      paramKeys: { ids: true }, context: { time: 'apply' }, kinds: [], mergeTimeDomain: false,
    });
    let bodyMounts = 0;

    let scopeResult: ScopeCheck = { status: 'valid', grantedRooms: ['R1'] };
    let scopeGate: { promise: Promise<ScopeCheck>; resolve: (v: ScopeCheck) => void } | null = null;
    let pendingResolve: ((res: SelectionResolveResult) => void) | null = null;

    function WorkspaceBody() {
      const ws = useWorkspacePanels(RULES, { depth: 2 });
      panels = ws;
      useEffect(() => {
        bodyMounts += 1;
      }, []);
      const heldEq = ws.open.flatMap(p => p.instance.inputs.flatMap(i => i.mode === 'hold' && i.value.shape === 'set' ? i.value.values : []));
      useMenuQuery(dataEndpoint, { ids: heldEq }, { enabled: heldEq.length > 0 });
      return (
        <div data-testid="workspace-body">
          {ws.open.map(p => <span key={p.slot}>{`${p.slot}:${p.problem ?? 'ok'}:시크릿패널:${heldEq.join('|')}`}</span>)}
        </div>
      );
    }

    function GatedMenuPage() {
      platform = useHostPlatform();
      return (
        <PlatformPage>
          <WorkspaceBody />
        </PlatformPage>
      );
    }

    const menus = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [
        menu('home', '/', {
          component: GatedMenuPage,
          savedViews: undefined,
          savedViewSupport: support,
          pageKeys: ['pins', 'eq'],
          repeatedPageKeys: ['pins', 'eq'],
          panels: DECLARED_PANELS,
          query: { mode: 'apply', autoApplyDefault: true },
        }),
      ],
    });

    const listeners = new Set<() => void>();
    let snapshot = session;
    const renew = async () => act(async () => {
      snapshot = { ...snapshot };
      listeners.forEach(listener => listener());
    });
    const adapter = testAdapter({
      session: () => snapshot,
      subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
      validateScope: async () => scopeGate ? scopeGate.promise : scopeResult,
      menuQuery: async request => {
        dataReads.push(request.params);
        return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'test-read' };
      },
      resolveSelection: ({ ids }) => {
        resolveCalls.push([...ids]);
        return new Promise(resolve => { pendingResolve = resolve; });
      },
    });

    sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
    window.history.replaceState(null, '', `/?scopeId=MEM&${period}`);
    render(
      <I18nProvider>
        <PlatformProvider registry={menus} adapter={adapter} savedViews={store} mainTabs>
          <RouteOutlet />
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );

    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await waitFor(() => expect(panels).not.toBeNull());

    if (costly) act(() => { panels!.addChart(madeChart('chart-mine')); });
    // Add held equipment EQ-GATE and confirm it.
    act(() => { panels!.add('table', { eq: { shape: 'set', values: ['EQ-GATE'] } }); });
    await waitFor(() => expect(pendingResolve).not.toBeNull());
    await act(async () => {
      pendingResolve!({ items: [{ id: 'EQ-GATE', status: 'ok', summary: { equipmentId: 'EQ-GATE', room: 'R1', axes: {} } }] });
      pendingResolve = null;
    });
    await waitFor(() => expect(panels!.open.find(p => p.slot === 'table')?.problem).toBeNull());
    expect(screen.getByTestId('workspace-body').textContent).toContain('EQ-GATE');
    await waitFor(() => expect(dataReads).toEqual([{ ids: ['EQ-GATE'] }]));

    // Reset counters and renew with Scope PENDING behind the real PlatformPage gate.
    dataReads.length = 0;
    resolveCalls.length = 0;
    const mountsBeforePending = bodyMounts;
    let resolveScope!: (v: ScopeCheck) => void;
    const pendingScope = new Promise<ScopeCheck>(resolve => { resolveScope = resolve; });
    scopeGate = { promise: pendingScope, resolve: resolveScope };
    await renew();
    await settle();

    // While Scope is pending: body is NOT mounted, nothing is read, drawn, or named in the DOM!
    expect(platform.scope.status).toBe('validating');
    expect(bodyMounts).toBe(mountsBeforePending);
    expect(screen.queryByTestId('workspace-body')).toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(!costly);
    expect(dataReads).toEqual([]);
    expect(resolveCalls).toEqual([]);
    expect(document.body.textContent ?? '').not.toContain('EQ-GATE');
    expect(document.body.textContent ?? '').not.toContain('시크릿패널');

    // Now Scope is REFUSED (forbidden): still nothing read, drawn, or named!
    await act(async () => {
      const current = scopeGate;
      scopeGate = null;
      scopeResult = { status: 'forbidden', grantedRooms: [] };
      current?.resolve({ status: 'forbidden', grantedRooms: [] });
    });
    await waitFor(() => expect(platform.scope.status).toBe('forbidden'));
    expect(bodyMounts).toBe(mountsBeforePending);
    expect(screen.queryByTestId('workspace-body')).toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(!costly);
    expect(dataReads).toEqual([]);
    expect(resolveCalls).toEqual([]);
    expect(document.body.textContent ?? '').not.toContain('EQ-GATE');
    expect(document.body.textContent ?? '').not.toContain('시크릿패널');

    // Scope becomes valid again on next renewal: workspace remounts, kept panel comes back, hold is re-checked and withheld until confirmed.
    scopeResult = { status: 'valid', grantedRooms: ['R1'] };
    await renew();
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await waitFor(() => expect(screen.getByTestId('workspace-body')).toBeTruthy());
    expect(bodyMounts).toBe(mountsBeforePending + 1);
    expect(panels!.open.map(p => p.slot).sort()).toEqual(costly ? ['saved-instance-chart-mine', 'table'] : ['table']);
    expect(panels!.open.find(p => p.slot === 'table')?.problem).toBe('checking');
    expect(dataReads).toEqual([]);
    expect(document.body.textContent ?? '').not.toContain('EQ-GATE');

    // Confirming EQ-GATE restores it cleanly.
    await waitFor(() => expect(pendingResolve).not.toBeNull());
    await act(async () => {
      pendingResolve!({ items: [{ id: 'EQ-GATE', status: 'ok', summary: { equipmentId: 'EQ-GATE', room: 'R1', axes: {} } }] });
      pendingResolve = null;
    });
    await waitFor(() => expect(panels!.open.find(p => p.slot === 'table')?.problem).toBeNull());
    await waitFor(() => expect(dataReads).toEqual([{ ids: ['EQ-GATE'] }]));
    expect(screen.getByTestId('workspace-body').textContent).toContain('EQ-GATE');
  });
});
