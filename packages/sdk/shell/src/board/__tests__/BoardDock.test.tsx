import { AppShell } from '../../frame/AppShell';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { Profiler, StrictMode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { defineEndpoint, type PlatformAdapter, type Session, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisChartFrame, PlatformPage } from '@ap/components';
import { DetailPanelFullscreenContext } from '@ap/ui';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { BoardSurface } from '../BoardSurface';
import { resetBoardPresentationForTests } from '../boardPresentation';
import { addPane, freshBoard, parseBoardV2, setPane, setTree, type Board, type LayoutNode } from '../boardModel';
import { groupsOf, toDockTree } from '../boardDockTree';
import { BOARD_LAYOUT_ENGINE_KEY } from '../layoutEngine';
import { legacyBoard as boardOf, legacySheet as sheet, seedLegacy as seed, v2Board, V2_KEY } from '../__fixtures__/legacyBoard';
// RouteOutlet loads the board lazily (#821); evaluate it up front so a short settle does not race a cold dynamic import.
import '../BoardHost';

const dockProbe = vi.hoisted(() => ({ latest: undefined as undefined | import('@ap/components/dock').DockLayoutProps }));
vi.mock('@ap/components/dock', async importActual => {
  const actual = await importActual<typeof import('@ap/components/dock')>();
  return { ...actual, DockLayout: (props: import('@ap/components/dock').DockLayoutProps) => { dockProbe.latest = props; return <actual.DockLayout {...props} />; } };
});

// The engine's api, taken from its ready event: the shell has no dependency on the engine, so the test reaches it through the components engine seam.
const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).probeDockEngine());

// jsdom has no layout. Report the shared viewport size, plus any width set explicitly for a group strip.
function installResizeObserver() {
  const size = { width: 900, height: 600 };
  let deferred = false;
  const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();
  const report = (observer: { callback: ResizeObserverCallback }, target: Element) => {
    const stripWidth = target.classList.contains('dv-tabs-and-actions-container') ? target.getBoundingClientRect().width : 0;
    const width = stripWidth || size.width;
    const rect = { width, height: size.height, top: 0, left: 0, right: width, bottom: size.height, x: 0, y: 0 };
    observer.callback([{ target, contentRect: rect } as ResizeObserverEntry], observer as unknown as ResizeObserver);
  };
  class FakeResizeObserver {
    private entry = { callback: undefined as unknown as ResizeObserverCallback, targets: new Set<Element>() };
    constructor(callback: ResizeObserverCallback) { this.entry.callback = callback; observers.add(this.entry); }
    observe(target: Element) { this.entry.targets.add(target); if (!deferred) report(this.entry, target); }
    unobserve(target: Element) { this.entry.targets.delete(target); }
    disconnect() { this.entry.targets.clear(); observers.delete(this.entry); }
  }
  const previous = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  return {
    defer(next: boolean) { deferred = next; },
    resize(width: number, height = size.height) {
      size.width = width; size.height = height;
      act(() => { observers.forEach(observer => { observer.targets.forEach(target => { report(observer, target); }); }); });
    },
    restore() { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previous; },
  };
}
const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const apply = { ...noContext, time: 'apply' as const };
const endpoint = defineEndpoint<{ page: number }, { text: string }>({
  id: 'dock.rows', menuId: 'alpha', paramKeys: { page: true }, permission: 'console:access', requiresScope: false, context: { time: 'apply' }, kinds: ['collection'], mergeTimeDomain: false,
});
let queries = 0;
function Rows() {
  const query = useMenuQuery(endpoint, { page: 1 });
  return <PlatformPage><p data-testid="rows">{query.response?.data?.text ?? query.status}</p></PlatformPage>;
}
function Plain() {
  const { paneId } = useHostPlatform();
  return <PlatformPage><p data-testid="pane">{paneId ?? 'main'}</p></PlatformPage>;
}
function DirectChart() {
  return <AnalysisChartFrame chartId="board-chart" title="Board chart" unit="s" xType="category" series={[]} />;
}
const entry = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: apply, pageType: 'analysis' as const, query: { mode: 'live' as const }, features, pageKeys: ['tab'], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...entry('home', '/', { component: Plain, features: { ...features, board: false } }), primary: true },
    entry('alpha', '/alpha', { component: Rows, label: { ko: '알파', en: 'Alpha' }, permission: 'console:access' }),
    entry('chart', '/chart', { component: DirectChart }),
    entry('beta', '/beta', { component: Plain, label: { ko: '베타', en: 'Beta' } }),
  ],
});

const alpha = (query = '') => ({ menuId: 'alpha', params: {}, query });
const beta = (query = '') => ({ menuId: 'beta', params: {}, query });
const w1 = '?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
const w2 = '?from=2026-08-01T00:00:00&to=2026-08-02T00:00:00';

let session: Session;
const listeners = new Set<() => void>();
const menuQuery = vi.fn(async () => {
  queries += 1;
  return { outcome: 'ok' as const, data: { text: `ROW-${queries}` }, assessments: [{ kind: 'collection' as const, state: 'clear' as const }], trust: null, correlationId: `c${queries}` };
});
function mount(url = '/board', permissions: Session['user']['permissions'] = ['platform:view', 'console:access'], adapterOver: Partial<PlatformAdapter> = {}, strict = false, onRender?: () => void) {
  window.history.replaceState(null, '', url);
  session = testSession(permissions);
  const adapter = testAdapter({ session: () => session, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; }, menuQuery: menuQuery as unknown as PlatformAdapter['menuQuery'], ...adapterOver });
  const tree = <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>;
  return render(onRender ? <Profiler id="board" onRender={onRender}>{tree}</Profiler> : strict ? <StrictMode>{tree}</StrictMode> : tree);
}
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 30)));
const openMenu = (trigger: HTMLElement) => { act(() => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); }); };

const ready = async (tailSettle = true) => {
  await waitFor(() => { expect(paneTabs().length).toBeGreaterThan(0); });
  await waitFor(() => {
    const visible = Array.from(document.querySelectorAll<HTMLElement>('[data-dock-visible="true"]'));
    expect(visible.length).toBeGreaterThan(0);
    visible.forEach(element => { expect(element).toBeVisible(); });
  });
  if (tailSettle) await settle();
};
const paneTabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]'));
// A tab is named by the engine (`칸 n · 메뉴명`); its content is the badge, the name and the X.
const tabLabels = () => paneTabs().map(tab => tab.getAttribute('aria-label'));
const tabOf = (label: string) => paneTabs().find(tab => tab.getAttribute('aria-label') === label)!;
const badgeOf = (label: string) => tabOf(label).querySelector('[data-pane-badge]')!;
const paneRoot = (n: number) => document.querySelector<HTMLElement>(`[data-pane-index="${n - 1}"]`)!;
// The head of the pane that is its group's active tab sits in that group's strip: one `칸 N 동작` menu with the content and the layout actions.
const paneMenu = (n: number) => screen.getAllByRole('button', { name: `칸 ${n} 동작` })[0];
/** Opens pane `n`'s group menu and picks `item`; then waits `after` (default: the shared 30 ms settle). */
const chooseGroupItem = async (n: number, item: string, after?: () => Promise<void>) => {
  openMenu(paneMenu(n));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await (after ? after() : settle());
};
const v2 = (): Board => parseBoardV2(JSON.parse(localStorage.getItem(V2_KEY)!))!;
const tree = (): LayoutNode => v2().sheets[0].tree;
const seedV2 = (board: Board) => { localStorage.setItem(V2_KEY, JSON.stringify(board)); };
const group = (panes: string[], active = panes[0]!): LayoutNode => ({ type: 'group', panes, active });
/** A sheet `a` of `count` panes (4 groups of the 2×2, the rest tabs), all with a screen; stored as `v:3` once it is over four. */
const bigBoard = (count: number): Board => {
  let board = v2Board(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w1), alpha(w2), beta(w2)] })]));
  while (board.sheets[0].panes.length < count) board = addPane(board, 'a', false);
  for (let i = 4; i < count; i++) board = setPane(board, 'a', i, i % 2 ? beta(w1) : alpha(`?from=2026-07-0${i}T00:00:00&to=2026-07-0${i}T12:00:00`));
  return { ...board, v: count > 4 ? 3 : 2 };
};

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
  localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'dock');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  queries = 0;
  menuQuery.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); listeners.clear(); window.history.replaceState(null, '', '/'); });

describe('dock renderer: first and restored width', () => {
  const strips = () => document.querySelectorAll('[data-board-dock] [role="tablist"]');
  const seedPair = () => seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));

  function box(width: number) {
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-board-dock') ? new DOMRect(0, 0, width, 600) : original.call(this);
    });
    onTestFinished(() => { spy.mockRestore(); observer.defer(false); observer.resize(900); resetBoardPresentationForTests(); });
  }

  it('keeps two strips through minimization with a zero observation and wide restore', async () => {
    box(900);
    const areaWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-board-window-area') ? 1600 : 0;
    });
    const areaHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-board-window-area') ? 900 : 0;
    });
    onTestFinished(() => { areaWidth.mockRestore(); areaHeight.mockRestore(); });
    seedPair();
    const shown: number[] = [];
    mount('/board?sheet=a', undefined, {}, false, () => {
      const [first] = strips();
      if (first && !first.closest('[hidden]')) shown.push(strips().length);
    });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '창으로 보기' }));
    await ready();
    expect(document.querySelector('[data-board-host]')).toHaveAttribute('data-board-display', 'window');
    expect(strips()).toHaveLength(2);
    const before = Array.from(strips());

    fireEvent.click(screen.getByRole('button', { name: '최소화' }));
    observer.resize(0);
    expect(strips()).toHaveLength(2);
    strips().forEach((strip, index) => { expect(strip).toBe(before[index]); });
    fireEvent.click(screen.getByRole('button', { name: '분석 보드(최소화됨, 눌러 복원)' }));
    expect(strips()).toHaveLength(2);
    observer.resize(0);
    expect(strips()).toHaveLength(2);
    expect(shown).not.toContain(1);
  });

  it('starts with one strip in a narrow board before the observer delivers', async () => {
    box(600);
    observer.defer(true);
    seedPair();
    const shown: number[] = [];
    const projections: string[] = [];
    mount('/board?sheet=a', undefined, {}, false, () => {
      const narrow = document.querySelector('[data-board-dock] [data-dock-narrow]')?.getAttribute('data-dock-narrow');
      if (narrow) projections.push(narrow);
      if (strips().length) shown.push(strips().length);
    });
    await waitFor(() => { expect(strips().length).toBeGreaterThan(0); });
    expect(shown[0]).toBe(1);
    expect(projections).not.toContain('false');
    observer.resize(600);
    expect(shown).not.toContain(2);
  });
});

describe('dock renderer: tabs, selection and the Context bar', () => {
  it('joins a single Frame into the pane head: one More, one maximize, the chart tools in the strip (#3052)', async () => {
    const chart = { menuId: 'chart', params: {}, query: w1 };
    seed(boardOf([sheet('a', { layout: '1x2', panes: [chart, beta(w2)] })]));
    mount();
    await ready();
    const tab = screen.getByRole('tab', { name: '칸 1 · chart' });
    const header = tab.closest<HTMLElement>('.dv-tabs-and-actions-container')!;
    await waitFor(() => { expect(within(header).getByRole('toolbar', { name: '차트 동작' })).toBeInTheDocument(); });
    expect(header.querySelectorAll('[data-dock-group-menu]')).toHaveLength(1);
    expect(within(header).queryByRole('button', { name: '칸 1 동작' })).toBeNull();
    expect(within(header).getAllByRole('button', { name: '칸 1 최대화' })).toHaveLength(1);
    expect(within(header).getByRole('toolbar', { name: '차트 동작' })).toContainElement(within(header).getByRole('button', { name: '칸 1 최대화' }));
    // The pane head orders itself before the chart tools and keeps its width only as their sibling.
    expect(header.querySelector('[data-pane-head-slot]')!.parentElement).toBe(header.querySelector('[data-dock-chart-toolbar-slot]')!.parentElement);
    // A pane without a Frame keeps its own head.
    const other = screen.getByRole('tab', { name: /^칸 2/ }).closest<HTMLElement>('.dv-tabs-and-actions-container')!;
    expect(within(other).getByRole('button', { name: '칸 2 동작' })).toBeInTheDocument();
    expect(within(other).queryByRole('toolbar', { name: '차트 동작' })).toBeNull();
  });

  it('offers the pane and layout actions in the merged More, and a move returns focus to the tab (#3052)', async () => {
    const chart = { menuId: 'chart', params: {}, query: w1 };
    seed(boardOf([sheet('a', { layout: '1x2', panes: [chart, beta(w2)] })]));
    mount();
    await ready();
    const header = screen.getByRole('tab', { name: '칸 1 · chart' }).closest<HTMLElement>('.dv-tabs-and-actions-container')!;
    const more = await waitFor(() => within(header).getByRole('button', { name: / 더보기$/ }));
    fireEvent.click(more);
    const panel = await screen.findByRole('dialog', { name: / 더보기 메뉴$/ });
    for (const name of ['이 조건을 시트의 모든 칸에 적용', '비우기', '칸 1 최대화', '칸 2 묶음으로 옮기기']) expect(within(panel).getByRole('button', { name })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: '칸 2 묶음으로 옮기기' }));
    await settle();
    expect(groupsOf(tree())).toHaveLength(1);
    await waitFor(() => { expect(screen.getByRole('tab', { name: '칸 1 · chart' })).toHaveFocus(); });
  });

  it('keeps the non-opt-in Scope and Context controls available through engine loading and retry', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    let releaseFirst = () => {};
    let releaseRetry = () => {};
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const retry = new Promise<void>(resolve => { releaseRetry = resolve; });
    let renderEngine: () => void = () => { throw first; };
    const beforeRender = vi.fn(() => renderEngine());
    engine.beforeRender = beforeRender;
    onTestFinished(() => { delete engine.beforeRender; });
    const expectControls = () => {
      const row = document.querySelector<HTMLElement>('[data-board-context-row]')!;
      expect(within(row).getByRole('button', { name: /^Scope/ })).toBeEnabled();
      expect(within(row).getByRole('button', { name: /기간/ })).toBeEnabled();
    };
    mount('/board?sheet=a');
    await waitFor(() => expect(beforeRender).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('[data-dock-layout] [role="status"][aria-busy]')).not.toBeNull());
    expectControls();
    renderEngine = () => { throw new TypeError('Failed to fetch dynamically imported module: dock engine'); };
    await act(async () => releaseFirst());
    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    expectControls();
    renderEngine = () => { throw retry; };
    fireEvent.click(retryButton);
    await waitFor(() => expect(document.querySelector('[data-dock-layout] [role="status"][aria-busy]')).not.toBeNull());
    expect(paneTabs()).toHaveLength(0);
    expectControls();
    renderEngine = () => {};
    await act(async () => releaseRetry());
    await ready();
    expectControls();
  });

  it('names every tab `칸 n · 메뉴명` (`빈 칸` when empty) and the header has 칸 추가 and 기본 배치 but no layout toggle or 크기 초기화', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸']);
    expect(screen.getByRole('button', { name: '칸 추가' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '기본 배치' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /레이아웃/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '크기 초기화' })).toBeNull();
  });

  it('shows the Context bar of the selected pane, and a click on a background tab selects that pane and makes it its group\'s active tab', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    expect(screen.getByRole('region', { name: '칸 1 · 분석 Context' })).toBeInTheDocument();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect(tabLabels()).toEqual(['칸 2 · 베타', '칸 1 · 알파']);
    expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(tabOf('칸 2 · 베타'));
    await settle();
    expect(screen.getByRole('region', { name: '칸 2 · 분석 Context' })).toBeInTheDocument();
    expect(tabOf('칸 2 · 베타')).toHaveAttribute('aria-selected', 'true');
    expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-selected', 'false');
    const [p1, p2] = v2().sheets[0].panes;
    expect(tree()).toEqual(group([p2.id, p1.id], p2.id));
  });

  it('fills the selected pane\'s tab badge like the Context bar\'s (no dot), and keeps the numbers after a move', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    expect(badgeOf('칸 1 · 알파')).toHaveAttribute('data-selected', 'true');
    expect(badgeOf('칸 2 · 베타')).toHaveAttribute('data-selected', 'false');
    expect(document.querySelector('[data-pane-tab-mark]')).toBeNull();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect(tabLabels().sort()).toEqual(['칸 1 · 알파', '칸 2 · 베타']);
    expect(paneRoot(1)).toHaveAttribute('data-pane-index', '0');
    // Only the pane that is its group's active tab draws a head; the one in the background has none until it is in front.
    expect(document.querySelector('[data-pane-head-slot]')).toHaveAttribute('data-pane-head-slot', v2().sheets[0].panes[0].id);
    expect(screen.queryAllByRole('button', { name: '칸 2 동작' })).toHaveLength(0);
  });

  it('gives every pane the Kernel id `<sheet>.<slot id>`, unchanged by a move', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), alpha(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    const before = [1, 2].map(n => paneRoot(n).dataset.paneId);
    expect(before.every(id => /^a\.p\w+$/.test(id ?? ''))).toBe(true);
    expect(before[0]).not.toBe(before[1]);
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect([1, 2].map(n => paneRoot(n).dataset.paneId)).toEqual(before);
    expect(v2().sheets[0].panes.map(p => `a.${p.id}`)).toEqual(before);
  });
});

describe('dock renderer: Delete = 비우기, X, 칸 추가, 칸 닫기, 복제', () => {
  it('Delete on a content tab empties the pane, raises the undo toast, and 실행 취소 restores it; the engine closes nothing', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    tabOf('칸 2 · 베타').focus();
    await userEvent.keyboard('{Delete}');
    await settle();
    expect(await screen.findByText('칸 2를 비웠습니다')).toBeInTheDocument();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸']);
    expect(v2().sheets[0].panes[1].screen).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 베타']);
    expect(v2().sheets[0].panes[1].screen).toEqual(beta(w2));
  });

  it('the undo notice leaves after its 8 s window: an essential time limit, not the no-expiry action default (#886)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
      mount('/board?sheet=a');
      await ready();
      tabOf('칸 2 · 베타').focus();
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).keyboard('{Delete}');
      await settle();
      expect(await screen.findByText('칸 2를 비웠습니다')).toBeInTheDocument();
      // The board's sheet strip (41px) stays clear: the shared stack sits above it on the board (#886 G1).
      expect(document.querySelector('[data-toast-stack]')).toHaveClass('bottom-14');
      act(() => { vi.advanceTimersByTime(7000); });
      expect(screen.getByText('칸 2를 비웠습니다')).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1500); });
      await waitFor(() => expect(screen.queryByText('칸 2를 비웠습니다')).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it('Delete on an empty tab does nothing', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    tabOf('칸 2 · 빈 칸').focus();
    await userEvent.keyboard('{Delete}');
    await userEvent.keyboard('{Backspace}');
    await settle();
    expect(screen.queryByText(/비웠습니다/)).toBeNull();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸']);
    expect(localStorage.getItem(V2_KEY)).toBeNull();
  });

  it('the tab\'s X is shown only for a pane with content and does the same as 비우기', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    expect(screen.queryByRole('button', { name: '칸 2 비우기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '칸 1 비우기' }));
    await settle();
    expect(await screen.findByText('칸 1을 비웠습니다')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '칸 1 비우기' })).toBeNull();
    expect(tabLabels()).toEqual(['칸 1 · 빈 칸', '칸 2 · 빈 칸']);
  });

  it('칸 추가 adds pane 3 on a 2-pane sheet, keeps four display groups from the fifth pane on and is disabled with its reason at 8 panes (893e)', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toHaveLength(3); });
    expect(tabLabels()).toContain('칸 3 · 빈 칸');
    expect(v2().sheets[0].panes).toHaveLength(3);
    expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[2].id);
    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toHaveLength(4); });
    expect(screen.getByRole('button', { name: '칸 추가' })).toBeEnabled();
    for (let n = 5; n <= 8; n++) {
      fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
      await waitFor(() => { expect(tabLabels()).toHaveLength(n); });
      expect(groupsOf(tree())).toHaveLength(4);
    }
    const add = screen.getByRole('button', { name: '칸 추가' });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription('시트당 분석 화면 8개까지 둘 수 있습니다.');
    expect(add).not.toHaveAccessibleDescription(/표시 영역/);
    expect(JSON.parse(localStorage.getItem(V2_KEY)!).v).toBe(3);
    // Six dock mounts in a row: about 1 s here, but past the 5 s default on the loaded CI runner (#981 run 40392437172).
  }, 30_000);

  it('칸 닫기 on the empty pane 2 of 3 renumbers pane 3 to 2 without re-querying, and 실행 취소 puts it back', async () => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    board = addPane(addPane(board, id), id);
    board = setPane(setPane(setPane(board, id, 0, alpha(w1)), id, 1, null), id, 2, alpha(w2));
    seedV2(board);
    mount(`/board?sheet=${id}`);
    await ready();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸', '칸 3 · 알파']);
    const calls = menuQuery.mock.calls.length;
    openMenu(paneMenu(2));
    fireEvent.click(await screen.findByRole('menuitem', { name: '칸 2 닫기' }));
    await settle();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 알파']);
    expect(await screen.findByText('칸 2를 닫았습니다. 칸 3은 칸 2가 됩니다.')).toBeInTheDocument();
    expect(v2().sheets[0].panes.map(p => p.screen?.query)).toEqual([w1, w2]);
    expect(menuQuery.mock.calls.length).toBe(calls);
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸', '칸 3 · 알파']);
    expect(v2().sheets[0].panes.map(p => p.screen?.query ?? null)).toEqual([w1, null, w2]);
    expect(menuQuery.mock.calls.length).toBe(calls);
  });

  it('offers 칸 닫기 only for an empty pane that is not the sheet\'s only pane, and always the layout actions', async () => {
    seed(boardOf([sheet('a')]));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    expect(await screen.findByRole('menuitem', { name: '칸 1 최대화' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '칸 1 닫기' })).toBeNull();
    cleanup();
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    expect(await screen.findByRole('menuitem', { name: '복제' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '칸 1 닫기' })).toBeNull();
  });

  it('복제 with no empty pane creates pane 3 holding the copy, and 실행 취소 takes the new pane away again', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    const item = await screen.findByRole('menuitem', { name: '복제' });
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    await settle();
    expect(tabLabels()).toContain('칸 3 · 알파');
    expect(v2().sheets[0].panes[2].screen).toEqual(alpha(w1));
    expect(await screen.findByText('칸 1을 칸 3에 복제했습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 베타']);
    expect(v2().sheets[0].panes).toHaveLength(2);
  });

  it('복제 stays off at eight panes with no empty pane', async () => {
    seedV2(bigBoard(8));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    const item = await screen.findByRole('menuitem', { name: /복제/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('빈 칸이 없습니다');
  });
});

describe('dock renderer: group commands', () => {
  it('merge, split right and split down produce the expected trees', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    const [p1, p2] = v2().sheets[0].panes.map(p => p.id);
    expect(tree()).toEqual(group([p2, p1], p1));
    await chooseGroupItem(1, '아래로 나누기');
    expect(tree()).toEqual({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group([p2]), group([p1])] });
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect(tree()).toEqual(group([p2, p1], p1));
    await chooseGroupItem(1, '오른쪽으로 나누기');
    expect(tree()).toEqual({ type: 'branch', dir: 'row', sizes: [50, 50], children: [group([p2]), group([p1])] });
  });

  it('stores the layout a sash drag reports once, with its sizes (#754)', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    // jsdom's board is already at its minimum width, so the sash cannot move: the engine's drag report is the layout it hands the board.
    const props = dockProbe.latest!;
    const shown = props.layout;
    expect(shown).toMatchObject({ type: 'branch', dir: 'row', sizes: [50, 50] });
    const written = vi.spyOn(localStorage, 'setItem');
    act(() => { props.onLayoutChange({ ...shown, sizes: [62, 38] } as typeof shown); });
    await settle();
    expect(tree()).toMatchObject({ type: 'branch', dir: 'row', sizes: [62, 38] });
    expect(written.mock.calls.filter(([key]) => key === V2_KEY)).toHaveLength(1);
  });

  it('leaves the stored board as it was when the board unmounts with the pointer still down on a sash, and a fresh mount drags normally (#1013)', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    const sashEvent = (type: string, target: EventTarget, clientX: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientX, clientY: 0, pointerId: 1 });
      act(() => { target.dispatchEvent(event); });
    };
    const frames = async (from: number) => {
      for (let i = 1; i <= 6; i += 1) {
        sashEvent('pointermove', document, from + i * 10);
        act(() => { engine.api!.panels[0]!.api.setSize({ width: from + i * 10 }); });
        for (let j = 0; j < 8; j += 1) await Promise.resolve();
      }
    };
    const sash = () => screen.getByRole('separator', { name: /칸 1.*칸 2/ });
    const first = mount('/board?sheet=a');
    await ready();
    const written = vi.spyOn(localStorage, 'setItem');
    const boardWrites = () => written.mock.calls.filter(([key]) => key === V2_KEY).length;
    sashEvent('pointerdown', sash(), 350);
    await frames(350);
    expect(boardWrites()).toBe(0);
    sashEvent('pointerup', document, 410);
    await settle();
    expect(boardWrites()).toBe(1);
    written.mockClear();
    const before = localStorage.getItem(V2_KEY);
    // A second drag, then unmount with the pointer down: nothing more is written.
    sashEvent('pointerdown', sash(), 510);
    await frames(510);
    first.unmount();
    // A late release from the detached board cannot write or affect the next mount.
    sashEvent('pointerup', document, 0);
    await settle();
    expect(written.mock.calls.filter(([key]) => key === V2_KEY)).toHaveLength(0);
    expect(localStorage.getItem(V2_KEY)).toBe(before);
    cleanup();
    mount('/board?sheet=a');
    await ready();
    expect(paneTabs().length).toBeGreaterThan(0);
    written.mockClear();
    sashEvent('pointerdown', sash(), 450);
    await frames(450);
    expect(boardWrites()).toBe(0);
    sashEvent('pointerup', document, 510);
    await settle();
    expect(boardWrites()).toBe(1);
    const props = dockProbe.latest!;
    act(() => { props.onLayoutChange({ ...props.layout, sizes: [60, 40] } as typeof props.layout); });
    await settle();
    expect(tree()).toMatchObject({ type: 'branch', dir: 'row', sizes: [60, 40] });
  });

  it('offers split only for a group with two or more panes', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    expect(await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '오른쪽으로 나누기' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '아래로 나누기' })).toBeNull();
  });

  it('lists the move targets by lowest pane number, not by where the groups sit', async () => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    for (let n = 1; n < 3; n++) board = addPane(board, id);
    for (let n = 0; n < 3; n++) board = setPane(board, id, n, alpha(n % 2 === 0 ? w1 : w2));
    const [p1, p2, p3] = board.sheets[0].panes.map(pane => pane.id);
    // Reading order is 3, 2, 1 (pane 3 on the left, 2 above 1 on the right): a menu that ordered by position would list 칸 3 first.
    seedV2(setTree(board, id, { type: 'branch', dir: 'row', sizes: [50, 50], children: [group([p3!]), { type: 'branch', dir: 'column', sizes: [50, 50], children: [group([p2!]), group([p1!])] }] }));
    mount(`/board?sheet=${id}`);
    await ready();
    openMenu(paneMenu(1));
    await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    expect(screen.getAllByRole('menuitem').map(item => item.textContent).filter(text => text?.endsWith('묶음으로 옮기기'))).toEqual(['칸 2 묶음으로 옮기기', '칸 3 묶음으로 옮기기']);
  });

  it('기본 배치 puts the default tree back', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await settle();
    const [p1, p2] = v2().sheets[0].panes.map(p => p.id);
    expect(tree()).toEqual({ type: 'branch', dir: 'row', sizes: [50, 50], children: [group([p1]), group([p2])] });
    await waitFor(() => { expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 베타']); });
  });
});

describe('dock renderer: no re-query', () => {
  it('tab switch, group move, 기본 배치, maximize and restore leave the per-pane menuQuery count unchanged', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), alpha(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    const initial = menuQuery.mock.calls.length;
    expect(initial).toBe(2);
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect(menuQuery.mock.calls.length).toBe(initial);
    await userEvent.click(tabOf('칸 2 · 알파'));
    await settle();
    expect(menuQuery.mock.calls.length).toBe(initial);
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await settle();
    expect(menuQuery.mock.calls.length).toBe(initial);
    await chooseGroupItem(1, '칸 1 최대화');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await chooseGroupItem(1, '원래 크기로');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    expect(menuQuery.mock.calls.length).toBe(initial);
  });
});

describe('dock renderer: permission revoke', () => {
  it('a pane in a background tab shows no previous data the moment its screen can no longer be mounted', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), alpha(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    const background = paneRoot(2);
    expect(background.closest('[data-dock-panel]')).toHaveAttribute('data-dock-visible', 'false');
    expect(within(background).getByTestId('rows')).toHaveTextContent(/^ROW-\d+$/);
    session = testSession(['platform:view']);
    act(() => { listeners.forEach(l => l()); });
    await settle();
    expect(within(paneRoot(2)).queryByTestId('rows')).toBeNull();
    expect(within(paneRoot(1)).queryByTestId('rows')).toBeNull();
    expect(document.body.textContent).not.toMatch(/ROW-\d+/);
  });
});

describe('dock renderer: maximize, Escape and the narrow display', () => {
  it('keeps the dock maximized when Escape is pressed in the board Context bar', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(2, '칸 2 최대화');
    await waitFor(() => expect(paneRoot(1).closest('[inert]')).not.toBeNull());
    const contextBar = screen.getByRole('region', { name: '칸 2 · 분석 Context' });
    fireEvent.keyDown(contextBar, { key: 'Escape' });
    expect(paneRoot(1).closest('[inert]')).not.toBeNull();
  });

  it('maximize from the pane menu hides the other panes; Escape restores and focuses the maximize toggle', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(2, '칸 2 최대화');
    await waitFor(() => { expect(paneRoot(1).closest('[inert]')).not.toBeNull(); });
    expect(paneRoot(2).closest('[inert]')).toBeNull();
    expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[1].id);
    const toggle = () => screen.getByRole('button', { name: '원래 크기로' });
    act(() => { toggle().focus(); });
    fireEvent.keyDown(toggle(), { key: 'Escape' });
    await waitFor(() => { expect(paneRoot(1).closest('[inert]')).toBeNull(); });
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '칸 2 최대화' }));
  });

  it('below 692px every pane sits in one tab group, and nothing is stored', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(document.querySelector('[data-dock-narrow="true"]')).not.toBeNull(); });
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 베타']);
    expect(localStorage.getItem(V2_KEY)).toBeNull();
    observer.resize(900);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(2); });
  });
});

describe('dock renderer: narrow display follows the selected pane (C1, U9)', () => {
  afterEach(() => { observer.resize(900, 600); });
  const visibleFlag = (n: number) => paneRoot(n).closest('[data-dock-panel]')?.getAttribute('data-dock-visible');

  it('shows the selected pane, not the first group\'s, and a tab chosen there selects that pane (the Context bar follows)', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(tabOf('칸 2 · 베타'));
    await settle();
    observer.resize(600);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    await waitFor(() => { expect(visibleFlag(2)).toBe('true'); });
    expect(visibleFlag(1)).toBe('false');
    expect(tabOf('칸 2 · 베타')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('region', { name: '칸 2 · 분석 Context' })).toBeInTheDocument();
    await userEvent.click(tabOf('칸 1 · 알파'));
    await settle();
    expect(screen.getByRole('region', { name: '칸 1 · 분석 Context' })).toBeInTheDocument();
    expect(visibleFlag(1)).toBe('true');
    expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[0].id);
  });

  it('칸 추가 in the narrow display shows the new pane it selects', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toHaveLength(3); });
    await waitFor(() => { expect(visibleFlag(3)).toBe('true'); });
    expect(screen.getByRole('region', { name: '칸 3 · 분석 Context' })).toBeInTheDocument();
    expect(tabOf('칸 3 · 빈 칸')).toHaveAttribute('aria-selected', 'true');
  });

  it('lists the tabs in pane-number order, whatever the wide arrangement is', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w1), alpha(w2), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 3 · 알파', '칸 2 · 베타', '칸 4 · 베타']);
    observer.resize(600);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    await waitFor(() => { expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 베타', '칸 3 · 알파', '칸 4 · 베타']); });
  });
});

describe('dock renderer: 칸 추가 (C2, U4)', () => {
  it('while a pane is maximized it ends the maximize first, so the new selected pane is on screen', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 1 최대화');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toHaveLength(3); });
    await waitFor(() => { expect(paneRoot(3).closest('[inert]')).toBeNull(); });
    expect(paneRoot(1).closest('[inert]')).toBeNull();
    expect(paneRoot(2).closest('[inert]')).toBeNull();
    expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[2].id);
    expect(screen.getByRole('region', { name: '칸 3 · 분석 Context' })).toBeInTheDocument();
  });

  it('builds the default arrangement of one pane more: four panes via 칸 추가 are 2×2', async () => {
    seed(boardOf([sheet('a')]));
    mount('/board?sheet=a');
    await ready();
    for (let n = 2; n <= 4; n++) {
      fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
      await waitFor(() => { expect(tabLabels()).toHaveLength(n); });
    }
    const [p1, p2, p3, p4] = v2().sheets[0].panes.map(p => p.id);
    expect(tree()).toEqual({
      type: 'branch', dir: 'row', sizes: [50, 50],
      children: [
        { type: 'branch', dir: 'column', sizes: [50, 50], children: [group([p1!]), group([p3!])] },
        { type: 'branch', dir: 'column', sizes: [50, 50], children: [group([p2!]), group([p4!])] },
      ],
    });
    expect(v2().sheets[0].selectedPaneId).toBe(p4);
  });
});

describe('dock renderer: clearing a pane keeps focus on its tab (U1, U5)', () => {
  it('Delete on a tab leaves focus on that tab, and a second Delete does nothing to another pane', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w2), alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    tabOf('칸 2 · 베타').focus();
    await userEvent.keyboard('{Delete}');
    await waitFor(() => { expect(tabLabels()).toContain('칸 2 · 빈 칸'); });
    await settle();
    expect(document.activeElement).toBe(tabOf('칸 2 · 빈 칸'));
    await userEvent.keyboard('{Delete}');
    await settle();
    expect(v2().sheets[0].panes.map(p => p.screen === null)).toEqual([false, true, false, false]);
  });

  it('the X clears on the first click whether or not the pane is selected, selects it, and focus stays on its tab', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w2), alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '칸 4 비우기' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 4 · 빈 칸'); });
    await settle();
    expect(await screen.findByText('칸 4를 비웠습니다')).toBeInTheDocument();
    expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[3].id);
    expect(document.activeElement).toBe(tabOf('칸 4 · 빈 칸'));
    expect(v2().sheets[0].panes.map(p => p.screen === null)).toEqual([false, false, false, true]);
  });
});

describe('dock renderer: undo addresses panes by slot (C3)', () => {
  it('undoing a clear after an earlier pane was closed restores the cleared pane and leaves the one now at its old number empty', async () => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    board = addPane(addPane(board, id), id);
    board = setPane(board, id, 1, alpha(w1));
    seedV2(board);
    mount(`/board?sheet=${id}`);
    await ready();
    expect(tabLabels()).toEqual(['칸 1 · 빈 칸', '칸 2 · 알파', '칸 3 · 빈 칸']);
    fireEvent.click(screen.getByRole('button', { name: '칸 2 비우기' }));
    await settle();
    openMenu(paneMenu(1));
    fireEvent.click(await screen.findByRole('menuitem', { name: '칸 1 닫기' }));
    await settle();
    expect(tabLabels()).toEqual(['칸 1 · 빈 칸', '칸 2 · 빈 칸']);
    const toast = (await screen.findByText('칸 2를 비웠습니다')).closest<HTMLElement>('[data-toast-item]')!;
    fireEvent.click(within(toast).getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(v2().sheets[0].panes.map(p => p.screen?.query ?? null)).toEqual([w1, null]);
    expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 빈 칸']);
  });
});

describe('dock renderer: keyboard order and focus (U2, U3)', () => {
  it('Tab on a tab goes through the buttons of its head into its pane, Shift+Tab returns the same way, and Tab out of a pane reaches the next group\'s tab', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    const panelOf = (n: number) => paneRoot(n).closest<HTMLElement>('[data-dock-panel]')!;
    const slot = (n: number) => document.querySelector<HTMLElement>(`[data-pane-head-slot="${paneRoot(n).dataset.paneId?.replace(/^a\./, '')}"]`)!;
    // The group's + (893a) sits between the active tab and the head: tab, +, head, pane.
    const plus = tabOf('칸 1 · 알파').closest('.dv-groupview')!.querySelector<HTMLElement>('[data-group-add]')!;
    tabOf('칸 1 · 알파').focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(plus);
    await userEvent.tab();
    expect(slot(1).contains(document.activeElement)).toBe(true);
    for (let step = 0; step < 6 && slot(1).contains(document.activeElement); step++) await userEvent.tab();
    expect(panelOf(1).contains(document.activeElement)).toBe(true);
    await userEvent.tab({ shift: true });
    expect(slot(1).contains(document.activeElement)).toBe(true);
    for (let step = 0; step < 6 && slot(1).contains(document.activeElement); step++) await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(plus);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));
    // From the last stop of pane 1 the next stop is pane 2's tab; Shift+Tab from that tab is back in pane 1.
    const stops = Array.from(panelOf(1).querySelectorAll<HTMLElement>('button, [tabindex="0"], a[href], input')).filter(el => el.tabIndex >= 0);
    act(() => { (stops[stops.length - 1] ?? panelOf(1)).focus(); });
    await userEvent.tab();
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));
    await userEvent.tab({ shift: true });
    expect(panelOf(1).contains(document.activeElement)).toBe(true);
  });

  it('on the default 2×2 Tab visits the tab groups in reading order: 칸 1, 2, 3, 4', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w2), alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    const visited: string[] = [];
    tabOf('칸 1 · 알파').focus();
    visited.push(document.activeElement?.getAttribute('aria-label') ?? '');
    for (let step = 0; step < 60 && visited.length < 4; step++) {
      await userEvent.tab();
      const tab = document.activeElement?.closest('[role="tab"]');
      if (tab && document.activeElement === tab) visited.push(tab.getAttribute('aria-label') ?? '');
    }
    expect(visited).toEqual(['칸 1 · 알파', '칸 2 · 베타', '칸 3 · 알파', '칸 4 · 베타']);
  });

  it('after a group ⋯ command focus lands on the moved pane\'s tab (merge, split right, split down)', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 1 · 알파')); });
    await chooseGroupItem(1, '아래로 나누기');
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 1 · 알파')); });
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    await chooseGroupItem(1, '오른쪽으로 나누기');
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 1 · 알파')); });
  });
});

describe('dock renderer: assistive technology and names (U7, Noticed)', () => {
  it('the selected pane\'s tab says it is the editing target, and tabs advertise the keys that act', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    await waitFor(() => { expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-description', '편집 대상 칸'); });
    expect(tabOf('칸 2 · 빈 칸')).not.toHaveAttribute('aria-description');
    expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-keyshortcuts', 'Delete Shift+F10');
    expect(tabOf('칸 2 · 빈 칸')).toHaveAttribute('aria-keyshortcuts', 'Shift+F10');
    await userEvent.click(tabOf('칸 2 · 빈 칸'));
    await waitFor(() => { expect(tabOf('칸 2 · 빈 칸')).toHaveAttribute('aria-description', '편집 대상 칸'); });
    expect(tabOf('칸 1 · 알파')).not.toHaveAttribute('aria-description');
  });

  it('names every separator by the two panes it sits between, with 와/과 by the number\'s final consonant', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w2), alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    await waitFor(() => { expect(screen.getAllByRole('separator')).toHaveLength(3); });
    expect(screen.getAllByRole('separator').map(item => item.getAttribute('aria-label') ?? item.textContent).sort())
      .toEqual(['칸 1과 칸 2 너비 조절', '칸 1과 칸 3 높이 조절', '칸 2와 칸 4 높이 조절']);
  });
});

describe('dock renderer: the pane head is one strip per group (ADR-0067 2c)', () => {
  const menuNames = () => {
    const menu = screen.getByRole('menu');
    return Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"]')).map(element => (element.getAttribute('role') === 'separator' ? '---' : element.textContent ?? ''));
  };
  const indexOfItem = (names: string[], text: string) => names.findIndex(name => name.startsWith(text));

  it('one 칸 N 동작 menu per group: the content actions, a separator, then the layout actions; there is no group menu', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    expect(screen.queryByRole('button', { name: /묶음 동작/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^칸 \d 동작$/ })).toHaveLength(2);
    openMenu(paneMenu(1));
    await screen.findByRole('menuitem', { name: '복제' });
    const names = menuNames();
    // The pane menu always had a separator before `비우기`; the layout group starts after the one that follows it.
    const separator = names.indexOf('---', indexOfItem(names, '비우기'));
    expect(indexOfItem(names, '이 조건을 시트의 모든 칸에 적용')).toBeLessThan(separator);
    expect(indexOfItem(names, '본 화면에서 열기')).toBeLessThan(separator);
    expect(indexOfItem(names, '바꾸기')).toBeLessThan(separator);
    expect(indexOfItem(names, '복제')).toBeLessThan(separator);
    expect(indexOfItem(names, '비우기')).toBeLessThan(separator);
    expect(indexOfItem(names, '비우기')).toBeGreaterThan(names.indexOf('---'));
    expect(indexOfItem(names, '칸 1 최대화')).toBeGreaterThan(separator);
    expect(indexOfItem(names, '칸 2 묶음으로 옮기기')).toBeGreaterThan(indexOfItem(names, '칸 1 최대화'));
    expect(names.some(name => name.startsWith('오른쪽으로 나누기'))).toBe(false);
  });

  it('lists the moves into other groups by ascending pane number', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w2), alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(4));
    await screen.findByRole('menu');
    const moves = menuNames().filter(name => name.endsWith('묶음으로 옮기기'));
    expect(moves).toEqual(['칸 1 묶음으로 옮기기', '칸 2 묶음으로 옮기기', '칸 3 묶음으로 옮기기']);
  });

  it('while maximized the layout group keeps only 원래 크기로 and the content group stays', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 1 최대화');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    openMenu(paneMenu(1));
    await screen.findByRole('menuitem', { name: '복제' });
    const names = menuNames();
    expect(indexOfItem(names, '원래 크기로')).toBeGreaterThan(names.indexOf('---'));
    expect(names.some(name => name.startsWith('칸 1 최대화'))).toBe(false);
    expect(names.some(name => name.endsWith('묶음으로 옮기기'))).toBe(false);
    expect(names.some(name => name.endsWith('나누기'))).toBe(false);
  });

  it('an empty pane offers 칸 N 닫기 then the layout actions, and the only pane has no 닫기', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), null] })]));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(tabOf('칸 2 · 빈 칸'));
    await settle();
    openMenu(paneMenu(2));
    await screen.findByRole('menuitem', { name: '칸 2 닫기' });
    const names = menuNames();
    expect(names.indexOf('칸 2 닫기')).toBeLessThan(names.indexOf('---'));
    expect(indexOfItem(names, '칸 2 최대화')).toBeGreaterThan(names.indexOf('---'));
    expect(names.some(name => name === '복제')).toBe(false);
  });

  it('the maximize toggle is in the head; its name flips, and the toggle, Escape and the menu each restore with focus on the toggle', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    const toggle = (name: string) => screen.getByRole('button', { name });
    // The toggle itself.
    await userEvent.click(toggle('칸 1 최대화'));
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await userEvent.click(toggle('원래 크기로'));
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(toggle('칸 1 최대화')); });
    // Escape.
    await userEvent.click(toggle('칸 1 최대화'));
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(toggle('칸 1 최대화')); });
    // The menu.
    await userEvent.click(toggle('칸 1 최대화'));
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await chooseGroupItem(1, '원래 크기로');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(toggle('칸 1 최대화')); });
  });

  it('Shift+F10 on a tab opens 칸 N 동작 with the first item focused; a right-click opens the same menu', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    tabOf('칸 1 · 알파').focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await screen.findByRole('menuitem', { name: '복제' });
    await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('menuitem'); });
    expect(document.activeElement).toBe(screen.getByRole('menu').querySelector('[role="menuitem"]:not([data-disabled])'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    fireEvent.contextMenu(tabOf('칸 2 · 베타'));
    expect(await screen.findByRole('menuitem', { name: '칸 2 최대화' })).toBeInTheDocument();
  });

  it('Shift+F10 on a background tab makes it the active, selected tab first, then opens its menu', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-selected', 'true');
    // The move hands focus to the moved pane's tab once the engine has laid it out (`focusTabSoon` retries up to 300 ms). Focusing 칸 2 before
    // that lands lets it pull focus back, and Shift+F10 then opens 칸 1's menu (#783: under CI load).
    await waitFor(() => { expect(tabOf('칸 1 · 알파')).toHaveFocus(); });
    tabOf('칸 2 · 베타').focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('menuitem', { name: '칸 2 최대화' })).toBeInTheDocument();
    await waitFor(() => { expect(tabOf('칸 2 · 베타')).toHaveAttribute('aria-selected', 'true'); });
    // The open menu hides the rest of the page from role queries; the store says which pane the Context bar reads.
    await waitFor(() => { expect(v2().sheets[0].selectedPaneId).toBe(v2().sheets[0].panes[1].id); });
    await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('menuitem'); });
  });

  it('changing the active tab of a group closes the open 같음 popover and ⋯ menu of the head it leaves', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), alpha(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 2 묶음으로 옮기기');
    await userEvent.click(screen.getByRole('button', { name: /^칸 1의 같은 조건/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await userEvent.click(tabOf('칸 2 · 알파'));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    openMenu(paneMenu(2));
    await screen.findByRole('menu');
    await userEvent.click(tabOf('칸 1 · 알파'), { pointerEventsCheck: 0 });
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryAllByRole('button', { name: '칸 2 동작' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: '칸 1 동작' })).toHaveLength(1);
  });

  it('칸 추가 puts focus on the new pane\'s tab at 3 and at 4 panes', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 3 · 빈 칸')); });
    await userEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 4 · 빈 칸'); });
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 4 · 빈 칸')); });
  });
});

describe('dock renderer: the head narrows against its tabs at 340px (docs/16 §4)', () => {
  const STRIP = 340;
  /** Measured parts of the head: the system chip 43px, the toggle and ⋯ 60px, a chip 107px, `+N` 27px, `같음 N` 50px. */
  const measure = (strip: number) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('dv-tabs-and-actions-container') ? strip
      : this.dataset.headFixed === 'actions' ? 60
        : this.hasAttribute('data-head-fixed') ? 43
          : this.dataset.chipMeasure === 'chip' ? 107
            : this.dataset.chipMeasure === 'same' ? 50
              : this.dataset.chipMeasure === 'more' ? 27 : 0;
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
  });
  /** `count` content panes: the first `together` in one tab group (pane 1 active), the rest each alone. The time differs between panes. */
  const seedGroup = (count: number, together: number) => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    for (let n = 1; n < count; n++) board = addPane(board, id);
    for (let n = 0; n < count; n++) board = setPane(board, id, n, alpha(n % 2 === 0 ? w1 : w2));
    const ids = board.sheets[0].panes.map(pane => pane.id);
    const grouped: LayoutNode = { type: 'group', panes: ids.slice(0, together), active: ids[0]! };
    const rest = ids.slice(together).map(pane => group([pane]));
    const tree: LayoutNode = rest.length === 0 ? grouped : { type: 'branch', dir: 'row', sizes: [grouped, ...rest].map(() => 100 / (rest.length + 1)), children: [grouped, ...rest] };
    seedV2(setTree(board, id, tree));
    return id;
  };
  const head = () => screen.getByRole('group', { name: '칸 1 머리' });
  const slotAttributes = () => ({ compact: head().hasAttribute('data-dock-compact'), wrap: head().hasAttribute('data-dock-wrap') });

  it.each([
    { tabs: 1, compact: false, wrap: false },
    { tabs: 2, compact: true, wrap: false },
    { tabs: 3, compact: true, wrap: true },
  ])('with $tabs tab(s): background tabs shrink to their badge $compact, the head moves to its own row $wrap; differing chips fold into +N until it does', async ({ tabs, compact, wrap }) => {
    const id = seedGroup(3, tabs);
    measure(STRIP);
    mount(`/board?sheet=${id}`);
    await ready();
    await waitFor(() => { expect(slotAttributes()).toEqual({ compact, wrap }); });
    const more = within(head()).queryByRole('button', { name: /조건 \d+개 더 보기/ });
    // Three tabs leave no room for the folded row beside them: the head takes a row of its own, wide enough for every chip.
    expect(more === null).toBe(wrap);
    expect(head().querySelector('[data-pane-chip="time"]') !== null).toBe(wrap);
  });

  it('a strip wide enough for the tabs at their minimum and every chip keeps them all', async () => {
    const id = seedGroup(3, 2);
    measure(900);
    mount(`/board?sheet=${id}`);
    await ready();
    await waitFor(() => { expect(head().querySelector('[data-pane-chip="time"]')).not.toBeNull(); });
    expect(slotAttributes()).toEqual({ compact: false, wrap: false });
    expect(within(head()).queryByRole('button', { name: /더 보기/ })).toBeNull();
  });
  /** Panes 1 and 2 in one group, no difference between them: the head has no chips and only its summary button (`같음 N`, or `조건 N` beside an empty pane). */
  const seedSummaryOnly = (secondEmpty: boolean) => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    board = addPane(board, id);
    board = setPane(board, id, 0, alpha(w1));
    if (!secondEmpty) board = setPane(board, id, 1, alpha(w1));
    const ids = board.sheets[0].panes.map(pane => pane.id);
    seedV2(setTree(board, id, group(ids)));
    return id;
  };

  it.each([
    { name: '같음 N beside an identical pane', secondEmpty: false },
    { name: '조건 N of a single screen beside an empty pane', secondEmpty: true },
  ])('C4: the visible summary button is counted with no difference chips too ($name): two tabs at 340px leave it no room, so the head takes its own row', async ({ secondEmpty }) => {
    const id = seedSummaryOnly(secondEmpty);
    measure(STRIP);
    mount(`/board?sheet=${id}`);
    await ready();
    expect(within(head()).getByRole('button', { name: /^칸 1의 (같은 조건|조건)/ })).toBeInTheDocument();
    await waitFor(() => { expect(slotAttributes()).toEqual({ compact: true, wrap: true }); });
  });

  it('U4: the floors of the tabs are measured: tabs that need less than the spec constants keep two tabs on one row at 335px, where the constants (136 + 46) would wrap', async () => {
    const id = seedGroup(3, 2);
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('dv-tabs-and-actions-container') ? 335
        : this.classList.contains('dv-tab') ? 120
          : this.hasAttribute('data-dock-tab-shrinkable') ? 64
            : this.dataset.headFixed === 'actions' ? 60
              : this.hasAttribute('data-head-fixed') ? 43
                : this.dataset.chipMeasure === 'chip' ? 107
                  : this.dataset.chipMeasure === 'same' ? 50
                    : this.dataset.chipMeasure === 'more' ? 27 : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
    });
    try {
      mount(`/board?sheet=${id}`);
      await ready();
      await waitFor(() => { expect(slotAttributes()).toEqual({ compact: true, wrap: false }); });
    } finally {
      spy.mockRestore();
    }
  });

  it('#978e: with four tabs a narrow strip shrinks only as many background tabs as it must, from the back; the active tab keeps its name', async () => {
    const id = seedGroup(4, 4);
    measure(700);
    mount(`/board?sheet=${id}`);
    await ready();
    const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('.dv-tab'));
    await waitFor(() => { expect([tabs().length, head().getAttribute('data-dock-compact'), tabs().filter(t => t.hasAttribute('data-dock-tab-compact')).length]).toEqual([4, '1', 1]); });
    const marks = tabs().map(t => t.hasAttribute('data-dock-tab-compact'));
    const shrunk = marks.filter(Boolean).length;
    expect(shrunk).toBeLessThan(3);
    // Taken from the back: the compact ones are the last background tabs, the first tab (active) is never one.
    expect(marks).toEqual([false, ...Array.from({ length: 3 }, (_, n) => n >= 3 - shrunk)]);
    expect(head().getAttribute('data-dock-compact')).toBe(String(shrunk));
    expect(head().hasAttribute('data-dock-wrap')).toBe(false);
    expect(tabs()[0]!.querySelector('[data-dock-tab-shrinkable]')?.textContent).toBeTruthy();
  });

  it('U4: the head\'s icon buttons (maximize, ⋯) are 28px', async () => {
    const id = seedGroup(3, 1);
    mount(`/board?sheet=${id}`);
    await ready();
    for (const name of ['칸 1 최대화', '칸 1 동작']) expect(within(head()).getByRole('button', { name }).className).toContain('size-7');
  });

});

describe('dock renderer: focus requests are answered once (FIX1 C2, C3)', () => {
  it('C2: a sheet round trip after 칸 추가 does not focus the added pane again', async () => {
    // A V2 board, so the pane ids the dock was told about are the stored ones when the sheet comes back.
    seedV2(v2Board(boardOf([sheet('a', { layout: '1x2', panes: [null, null] }), sheet('other')])));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 3 · 빈 칸')); });
    const sheetTab = (name: string) => document.querySelector<HTMLElement>(`[data-sheet-id="${name}"]`)!;
    await userEvent.click(sheetTab('other'));
    await waitFor(() => { expect(document.querySelector('[data-board-dock]')).not.toBeNull(); });
    // The dock of the returned sheet takes a while to draw its tabs in jsdom; the retries of a late focus request are spaced out so one would land after that.
    const real = globalThis.setTimeout;
    const spaced = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => real(callback, delay === 30 ? 300 : delay)) as unknown as typeof setTimeout);
    try {
      await userEvent.click(sheetTab('a'));
      await ready();
      await act(() => new Promise(resolve => { real(resolve, 800); }));
    } finally {
      spaced.mockRestore();
    }
    expect(document.activeElement).toBe(sheetTab('a'));
    expect(document.activeElement).not.toBe(tabOf('칸 3 · 빈 칸'));
  });

  // One case per restore route: a fresh setup each with its own default 5 s budget (#1129), every state change waited on what it changed instead of a fixed timer.
  it.each(['toggle', 'escape'] as const)('C3: restoring after another tab of the group became active puts focus on that pane\'s toggle, by %s', async restore => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    // #1129: no fixed tail timer on this path — the two condition waits inside `ready` are the readiness.
    await ready(false);
    await chooseGroupItem(2, '칸 1 묶음으로 옮기기', async () => {
      // The move is done when both tabs hang in the one remaining group.
      await waitFor(() => {
        expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1);
        expect(tabOf('칸 1 · 알파').closest('.dv-groupview')).toBe(tabOf('칸 2 · 베타').closest('.dv-groupview'));
      });
    });
    // The move leaves beta active: the click makes alpha its group's active tab, which draws the head the maximize toggle lives in.
    await userEvent.click(tabOf('칸 1 · 알파'));
    await waitFor(() => { expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-selected', 'true'); });
    const toggle = (name: string) => screen.getByRole('button', { name });
    // The head with the maximize toggle is drawn once alpha is the group's active tab.
    await userEvent.click(await screen.findByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(toggle('원래 크기로')).toBeInTheDocument(); });
    // Really maximized: the other pane is inert while the group is maximized.
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await userEvent.click(tabOf('칸 2 · 베타'));
    // The active tab changed while maximized: beta is the group's active tab, alpha is not.
    await waitFor(() => { expect(tabOf('칸 2 · 베타')).toHaveAttribute('aria-selected', 'true'); });
    expect(tabOf('칸 1 · 알파')).toHaveAttribute('aria-selected', 'false');
    if (restore === 'toggle') await userEvent.click(toggle('원래 크기로'));
    else { tabOf('칸 2 · 베타').focus(); await userEvent.keyboard('{Escape}'); }
    // Restored: the pane the maximize hid is on screen (not inert) again.
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(toggle('칸 2 최대화')); });
  });
});

describe('dock renderer: + after a group\'s last tab (#893a)', () => {
  const plusButtons = () => screen.getAllByRole('button', { name: '이 묶음에 분석 탭 추가' });
  const pickDialog = (n = 1) => screen.findByRole('dialog', { name: `칸 ${n} 묶음에 추가할 분석 화면` });
  const toastText = () => Array.from(document.querySelectorAll('[data-toast-item]')).map(item => item.textContent).join('\n');
  const twoGroups = () => seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));

  it('A6: every group has one, even with a single tab; it is a 24px+ button outside every tab, named by target and action', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    const buttons = plusButtons();
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.closest('[role="tab"]')).toBeNull();
      expect(button.closest('[role="tablist"]')).toBeNull();
      expect(button.className).toMatch(/\bw-8\b/);
      expect(button.className).toMatch(/\bh-8\b/);
    }
    expect(screen.getByRole('button', { name: '칸 추가' })).not.toBe(buttons[0]);
    expect(screen.getByRole('button', { name: '시트 추가' })).not.toBe(buttons[0]);
    const strip = buttons[0]!.closest('.dv-tabs-and-actions-container')!;
    const last = within(strip as HTMLElement).getAllByRole('tab').at(-1)!;
    expect(last.compareDocumentPosition(buttons[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('A1 in the screen: the picker opens first; picking adds the screen as the group\'s active last tab, focused, and the other group is untouched', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(plusButtons()[0]!);
    const dialog = await pickDialog();
    expect(tabLabels()).toHaveLength(2);
    await userEvent.click(within(dialog).getByRole('button', { name: '알파' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 알파'); });
    const stored = v2().sheets[0];
    expect(stored.panes).toHaveLength(3);
    expect(stored.selectedPaneId).toBe(stored.panes[2].id);
    const [first, second] = [stored.panes[0].id, stored.panes[1].id];
    const holder = (id: string) => (function find(node: LayoutNode): string[] | null { return node.type === 'group' ? (node.panes.includes(id) ? node.panes : null) : node.children.map(find).find(Boolean) ?? null; })(stored.tree);
    expect(holder(first)).toEqual([first, stored.panes[2].id]);
    expect(holder(second)).toEqual([second]);
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 3 · 알파')); });
    expect(tabOf('칸 3 · 알파')).toHaveAttribute('aria-selected', 'true');
  });

  it('A2: cancelling the picker (Esc) changes nothing, stores nothing and puts focus back on that +', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    const before = localStorage.getItem(V2_KEY);
    const labels = tabLabels();
    const second = plusButtons()[1]!;
    await userEvent.click(second);
    await pickDialog(2);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(tabLabels()).toEqual(labels);
    expect(localStorage.getItem(V2_KEY)).toBe(before);
    await waitFor(() => { expect(document.activeElement).toBe(second); });
  });

  it('A3: a sheet switch while the picker is open adds nothing anywhere and says so', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] }), sheet('b', { layout: '1x2', panes: [alpha(w2), beta(w1)] })]));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(plusButtons()[0]!);
    await pickDialog();
    act(() => { window.history.pushState(null, '', '/board?sheet=b'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();
    await userEvent.click(within(await pickDialog()).getByRole('button', { name: '알파' }));
    await settle();
    if (localStorage.getItem(V2_KEY) !== null) for (const stored of v2().sheets) expect(stored.panes).toHaveLength(2);
    expect(tabLabels()).toHaveLength(2);
    expect(toastText()).toContain('대상 묶음이 바뀌어 추가하지 않았습니다');
  });

  it('F1: the anchor\'s group changing while the picker is open adds nothing and says so', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    const [p1, p2] = dockProbe.latest!.panels.map(panel => panel.id);
    await userEvent.click(plusButtons()[0]!);
    await pickDialog();
    const before = localStorage.getItem(V2_KEY);
    act(() => { dockProbe.latest!.onLayoutChange({ type: 'group', panels: [p1!, p2!], active: p1! }); });
    await settle();
    const merged = localStorage.getItem(V2_KEY);
    expect(merged).not.toBe(before);
    await userEvent.click(within(await pickDialog()).getByRole('button', { name: '알파' }));
    await settle();
    expect(localStorage.getItem(V2_KEY)).toBe(merged);
    expect(v2().sheets[0].panes).toHaveLength(2);
    expect(toastText()).toContain('대상 묶음이 바뀌어 추가하지 않았습니다');
  });

  it('F1: the group title carries the lowest pane number of the pressed group', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(plusButtons()[1]!);
    expect(await pickDialog(2)).toBeInTheDocument();
  });

  it('F1: a user change while the picker is open adds nothing to the new user\'s board even with the same ids', async () => {
    const other = 'platform:board:v2:u2';
    const same = v2Board(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    seedV2(same);
    localStorage.setItem(other, JSON.stringify(same));
    mount('/board?sheet=a');
    await ready();
    await userEvent.click(plusButtons()[0]!);
    await pickDialog();
    session = testSession(['platform:view', 'console:access'], { user: { id: 'u2' } });
    act(() => { listeners.forEach(l => l()); });
    await settle();
    const mine = localStorage.getItem(V2_KEY);
    const theirs = localStorage.getItem(other);
    await userEvent.click(within(await pickDialog()).getByRole('button', { name: '알파' }));
    await settle();
    expect(localStorage.getItem(other)).toBe(theirs);
    expect(localStorage.getItem(V2_KEY)).toBe(mine);
    expect(tabLabels()).toHaveLength(2);
    expect(toastText()).toContain('대상 묶음이 바뀌어 추가하지 않았습니다');
  });

  it('A5: at 8 panes the + stays pressable, describes the limit and a press says it without opening the picker', async () => {
    seedV2(bigBoard(8));
    mount('/board?sheet=a');
    await ready();
    const plus = plusButtons()[0]!;
    expect(plus).toBeEnabled();
    expect(plus).toHaveAccessibleDescription(/시트당 분석 화면 8개까지/);
    expect(plus.getAttribute('aria-describedby')).toBe('board-group-add-off');
    const before = localStorage.getItem(V2_KEY);
    await userEvent.click(plus);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toastText()).toContain('시트당 분석 화면 8개까지');
    expect(toastText()).toContain('칸을 먼저 닫으세요(내용이 있는 칸은 비운 뒤 닫습니다)');
    expect(toastText()).not.toContain('표시 그룹');
    expect(document.getElementById('board-group-add-off')?.textContent ?? '').not.toContain('표시 그룹');
    expect(localStorage.getItem(V2_KEY)).toBe(before);
    expect(tabLabels()).toHaveLength(8);
  });

  it('A4: adding in the narrow one-group display puts the tab in the stored group, and widening keeps the stored split', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    await userEvent.click(plusButtons()[0]!);
    await userEvent.click(within(await pickDialog()).getByRole('button', { name: '알파' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 알파'); });
    const stored = v2().sheets[0];
    expect(stored.tree.type).toBe('branch');
    const groups = stored.tree.type === 'branch' ? stored.tree.children : [];
    expect(groups.map(node => (node.type === 'group' ? node.panes.length : 0))).toEqual([2, 1]);
    observer.resize(900);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(2); });
    const shown = Array.from(document.querySelectorAll('.dv-groupview')).map(view => Array.from(view.querySelectorAll('[role="tab"][data-tab-panel-id]')).map(tab => tab.getAttribute('aria-label')));
    expect(shown.map(tabs => tabs.length).sort()).toEqual([1, 2]);
    expect(shown.find(tabs => tabs.length === 2)).toContain('칸 3 · 알파');
    observer.resize(900, 600);
  });

  it('A7: pressing + in a maximized group keeps it maximized with the new tab shown', async () => {
    twoGroups();
    mount('/board?sheet=a');
    await ready();
    await chooseGroupItem(1, '칸 1 최대화');
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });
    await userEvent.click(plusButtons()[0]!);
    await userEvent.click(within(await pickDialog()).getByRole('button', { name: '베타' }));
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 베타'); });
    await waitFor(() => { expect(paneRoot(3).closest('[inert]')).toBeNull(); });
    expect(paneRoot(2).closest('[inert]')).not.toBeNull();
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    expect(tabOf('칸 3 · 베타')).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => { expect(document.activeElement).toBe(tabOf('칸 3 · 베타')); });
  });
});

describe('dock renderer: tab total and display groups are separate caps (893e, ADR-0089)', () => {
  const toastText = () => Array.from(document.querySelectorAll('[data-toast-item]')).map(item => item.textContent).join('\n');

  it('E4: at four groups a group of two tabs offers the splits off with the group limit, not the tab limit', async () => {
    seedV2(bigBoard(5));
    mount('/board?sheet=a');
    await ready();
    openMenu(paneMenu(1));
    for (const name of ['오른쪽으로 나누기', '아래로 나누기']) expect(await screen.findByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('note')).toHaveTextContent('표시 영역은 4개까지입니다. 나누려면 먼저 칸을 다른 묶음으로 옮기세요.');
    for (const name of ['오른쪽으로 나누기', '아래로 나누기']) {
      const reason = screen.getByRole('menuitem', { name }).getAttribute('aria-describedby');
      expect(reason).toBeTruthy();
      expect(document.getElementById(reason!)).toBe(screen.getByRole('note'));
    }
    expect(screen.getByRole('note')).not.toHaveTextContent('분석 화면');
    expect(groupsOf(tree())).toHaveLength(4);
  });

  it('E4: a layout with a fifth group (a drop that splits) is refused and the board keeps its four groups', async () => {
    seedV2(bigBoard(5));
    mount('/board?sheet=a');
    await ready();
    const stored = v2().sheets[0];
    const [a, b, c, d, e] = stored.panes.map(p => p.id) as [string, string, string, string, string];
    const five: LayoutNode = { type: 'branch', dir: 'row', sizes: [20, 20, 20, 20, 20], children: [a, b, c, d, e].map(id => group([id])) };
    const before = localStorage.getItem(V2_KEY);
    act(() => { dockProbe.latest!.onLayoutChange(toDockTree(five)); });
    await settle();
    expect(groupsOf(tree())).toHaveLength(4);
    expect(localStorage.getItem(V2_KEY)).toBe(before);
  });

  it('978b: at four groups the dock refuses a split drop of a shared-group tab and still accepts the middle', async () => {
    seedV2(bigBoard(5));
    mount('/board?sheet=a');
    await ready();
    const [a, b] = v2().sheets[0].panes.map(p => p.id) as [string, string];
    const canDropAt = dockProbe.latest!.canDropAt!;
    const shared = groupsOf(tree()).find(g => g.panes.length > 1)!.panes;
    const member = shared[0]!;
    for (const position of ['left', 'right', 'top', 'bottom'] as const) expect(canDropAt({ panelId: member, targetGroupPanelIds: [b], position })).toBe(false);
    expect(canDropAt({ panelId: member, targetGroupPanelIds: [b], position: 'center' })).toBe(true);
    expect(canDropAt({ panelId: a === member ? b : a, targetGroupPanelIds: [member], position: 'left' })).toBe(true);
  });

  it('978b: below four groups every drop place is accepted', async () => {
    seedV2(v2Board(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w1)] })])));
    mount('/board?sheet=a');
    await ready();
    const [a, b] = v2().sheets[0].panes.map(p => p.id) as [string, string];
    for (const position of ['left', 'right', 'top', 'bottom', 'center'] as const) expect(dockProbe.latest!.canDropAt!({ panelId: a, targetGroupPanelIds: [b], position })).toBe(true);
  });

  it('E6: a board with more than four panes opens in the dock although the browser asks for the grid, and says so once', async () => {
    localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'grid');
    seedV2(bigBoard(5));
    mount('/board?sheet=a');
    await ready();
    expect(document.querySelector('[data-board-grid]')).toBeNull();
    expect(document.querySelector('[data-board-dock]')).not.toBeNull();
    await waitFor(() => { expect(toastText()).toContain('격자 보기는 4칸까지라 이 보드는 도킹 보기로 엽니다'); });
    await userEvent.click(tabOf('칸 2 · 베타'));
    await settle();
    expect(toastText().split('격자 보기는 4칸까지').length - 1).toBe(1);
  });

  it.each([false, true])('E6: the grid-to-dock notice is raised once and stays visible (StrictMode: %s)', async strict => {
    localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'grid');
    seedV2(bigBoard(5));
    mount('/board?sheet=a', undefined, undefined, strict);
    await ready();
    await waitFor(() => { expect(toastText()).toContain('격자 보기는 4칸까지라 이 보드는 도킹 보기로 엽니다.'); });
    expect(toastText().split('격자 보기는 4칸까지라 이 보드는 도킹 보기로 엽니다.').length - 1).toBe(1);
  });

  it('E6: shrinking the sheet to four panes (close, undo) keeps the dock drawn for this visit, so the surviving panes are not remounted', async () => {
    localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'grid');
    seedV2({ ...addPane(bigBoard(4), 'a', false), v: 3 });
    mount('/board?sheet=a');
    await ready();
    expect(tabLabels()).toHaveLength(5);
    const mark = (n: number) => { paneRoot(n).setAttribute('data-keep-probe', `p${n}`); return paneRoot(n); };
    const kept = [mark(1), mark(2), mark(3), mark(4)];
    const stillSame = () => kept.forEach((node, i) => { expect(paneRoot(i + 1)).toBe(node); expect(node.isConnected).toBe(true); expect(node.getAttribute('data-keep-probe')).toBe(`p${i + 1}`); });
    await userEvent.click(tabOf('칸 5 · 빈 칸'));
    await settle();
    openMenu(paneMenu(5));
    fireEvent.click(await screen.findByRole('menuitem', { name: '칸 5 닫기' }));
    await settle();
    expect(tabLabels()).toHaveLength(4);
    expect(v2().v).toBe(2);
    expect(document.querySelector('[data-board-grid]')).toBeNull();
    expect(document.querySelector('[data-board-dock]')).not.toBeNull();
    stillSame();
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(tabLabels()).toHaveLength(5);
    expect(document.querySelector('[data-board-grid]')).toBeNull();
    stillSame();
  });

  it('E6: a board of four panes keeps the grid when the browser asks for it, with no notice', async () => {
    localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'grid');
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w1), alpha(w2), beta(w2)] })]));
    mount('/board?sheet=a');
    await waitFor(() => { expect(document.querySelector('[data-board-grid]')).not.toBeNull(); });
    expect(document.querySelector('[data-board-dock]')).toBeNull();
    expect(toastText()).not.toContain('격자 보기는 4칸까지');
  });

  it('E7: eight panes mount with one first query per pane that asks, and a ninth tab-less 칸 추가 does not re-query the others', async () => {
    seedV2(bigBoard(7));
    mount('/board?sheet=a');
    await ready();
    // `bigBoard` puts the querying screen (alpha) on panes 1, 3, 5 and 7, each with its own condition.
    const alphas = 4;
    await waitFor(() => { expect(menuQuery).toHaveBeenCalledTimes(alphas); });
    expect(tabLabels()).toHaveLength(7);
    await userEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    await waitFor(() => { expect(tabLabels()).toHaveLength(8); });
    await settle();
    expect(menuQuery).toHaveBeenCalledTimes(alphas);
  });
});

describe('dock renderer: pending focus hand-offs respect user focus moves (#4834)', () => {
  function holdTimers(delays: readonly number[] = [0]) {
    const real = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    let nextId = 100_000;
    let capturing = true;
    const held = new Map<number, { delay: number; run: () => void }>();
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      const ms = delay ?? 0;
      if (capturing && typeof fn === 'function' && delays.includes(ms)) {
        const id = nextId++;
        held.set(id, { delay: ms, run: () => { fn(...args); } });
        return id as unknown as ReturnType<typeof setTimeout>;
      }
      return real(fn, delay, ...args);
    }) as typeof setTimeout);
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: ReturnType<typeof setTimeout>) => {
      if (typeof id === 'number' && held.delete(id)) return;
      realClear(id);
    }) as typeof clearTimeout);
    return {
      count: (delay?: number) => (delay === undefined ? held.size : Array.from(held.values()).filter(item => item.delay === delay).length),
      stopCapturing() { capturing = false; },
      startCapturing() { capturing = true; },
      flush(delay?: number) {
        const batch = Array.from(held.entries()).filter(([, item]) => delay === undefined || item.delay === delay);
        for (const [id] of batch) held.delete(id);
        act(() => { for (const [, item] of batch) item.run(); });
      },
      restore() { capturing = false; spy.mockRestore(); clearSpy.mockRestore(); },
    };
  }

  function trackFocusInListeners() {
    const added = new Map<EventListenerOrEventListenerObject, boolean>();
    const realAdd = document.addEventListener.bind(document);
    const realRemove = document.removeEventListener.bind(document);
    const captureOf = (options?: boolean | AddEventListenerOptions) =>
      typeof options === 'boolean' ? options : Boolean(options?.capture);
    const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'focusin' && listener) added.set(listener, captureOf(options));
      realAdd(type, listener, options);
    });
    const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'focusin' && listener && added.get(listener) === captureOf(options)) added.delete(listener);
      realRemove(type, listener, options);
    });
    return {
      count: () => added.size,
      restore() { addSpy.mockRestore(); removeSpy.mockRestore(); },
    };
  }

  function mountSurface(sheetId: string, options: { visible?: boolean; expanded?: boolean } = {}) {
    session = testSession(['platform:view', 'console:access']);
    const adapter = testAdapter({
      session: () => session,
      subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
      menuQuery: menuQuery as unknown as PlatformAdapter['menuQuery'],
    });
    const Outlet = () => <p>pane</p>;
    const tree = (opts: { visible?: boolean; expanded?: boolean }) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <DetailPanelFullscreenContext.Provider value={{ expanded: opts.expanded ?? false, toggle: () => {} }}>
            <BoardSurface sheetId={sheetId} onSheetChange={() => {}} arrivalKey="x" visible={opts.visible ?? true} Outlet={Outlet} />
          </DetailPanelFullscreenContext.Provider>
        </PlatformProvider>
      </I18nProvider>
    );
    const view = render(tree(options));
    return {
      rerender: (next: { visible?: boolean; expanded?: boolean }) => { view.rerender(tree(next)); },
    };
  }

  it('칸 추가 leaves focus on another pane tab when the person moved focus before the hand-off timer fired', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);
    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    expect(timers.count()).toBeGreaterThan(0);

    act(() => { tabOf('칸 1 · 알파').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));

    timers.flush();
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));
  });

  it('칸 추가 leaves focus where an arrow key on a tab (dock interaction focus) moved it', async () => {
    let board = v2Board(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    const [p1, p2] = board.sheets[0].panes;
    board = setTree(board, 'a', group([p1.id, p2.id], p1.id));
    seedV2(board);
    mount('/board?sheet=a');
    await ready(false);

    act(() => { tabOf('칸 1 · 알파').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));

    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));
    expect(timers.count()).toBeGreaterThan(0);

    fireEvent.keyDown(tabOf('칸 1 · 알파'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));

    timers.flush();
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));
  });

  it('a dock recovery focus in between does not end the 칸 추가 hand-off: the new tab still gets focus', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);
    onTestFinished(() => observer.resize(900, 600));

    act(() => { tabOf('칸 1 · 알파').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));

    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    expect(timers.count()).toBeGreaterThan(0);

    // Narrowing rebuilds the groups; useDockGroupFocus recovers focus to the rebuilt tab with kind='recovery'.
    observer.resize(600);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    expect(document.activeElement).toBe(tabOf('칸 1 · 알파'));

    timers.flush();
    expect(document.activeElement).toBe(tabOf('칸 3 · 빈 칸'));
  });

  it('after maximize ends, a person focus move stops both the toggle hand-off and its fallback', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });

    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    timers.stopCapturing();
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    expect(timers.count()).toBeGreaterThan(0);

    act(() => { tabOf('칸 2 · 베타').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));

    timers.flush();
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));
  });

  it('covering the board while a hand-off waits cancels it: nothing is focused later and no focusin listener is left', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    const surface = mountSurface('a', { visible: true });
    await ready(false);

    const focusListeners = trackFocusInListeners();
    const timers = holdTimers([0]);
    onTestFinished(() => { timers.restore(); focusListeners.restore(); });

    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    expect(timers.count()).toBeGreaterThan(0);
    expect(focusListeners.count()).toBeGreaterThan(0);

    surface.rerender({ visible: false });
    await waitFor(() => { expect(focusListeners.count()).toBe(0); });

    const before = document.activeElement;
    timers.flush();
    expect(document.activeElement).toBe(before);
    expect(document.activeElement).not.toBe(tabOf('칸 3 · 빈 칸'));
  });

  it('칸 닫기 leaves focus where the person moved it before the selected-tab hand-off fires', async () => {
    let board = freshBoard('시트');
    const id = board.sheets[0].id;
    board = addPane(addPane(board, id), id);
    board = setPane(setPane(setPane(board, id, 0, alpha(w1)), id, 1, null), id, 2, alpha(w2));
    seedV2(board);
    mount(`/board?sheet=${id}`);
    await ready(false);

    openMenu(paneMenu(2));
    const closeItem = await screen.findByRole('menuitem', { name: '칸 2 닫기' });
    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(closeItem);
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toEqual(['칸 1 · 알파', '칸 2 · 알파']); });
    expect(timers.count()).toBeGreaterThan(0);

    const addButton = screen.getByRole('button', { name: '칸 추가' });
    act(() => { addButton.focus(); });
    expect(document.activeElement).toBe(addButton);

    timers.flush();
    expect(document.activeElement).toBe(addButton);
  });

  it('C1: ordinary dropdown restore does not restart focus hand-off after a person focus move before close callback', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });

    openMenu(paneMenu(1));
    const restoreItem = await screen.findByRole('menuitem', { name: '원래 크기로' });
    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(restoreItem);
    timers.stopCapturing();
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });
    expect(timers.count()).toBeGreaterThan(0);

    act(() => { tabOf('칸 2 · 베타').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));

    timers.flush();
    await settle();
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));
  });

  it('C1: layout move from dropdown does not steal focus moved before the close callback fires', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    openMenu(paneMenu(1));
    const moveItem = await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    const timers = holdTimers([0]);
    onTestFinished(() => timers.restore());

    fireEvent.click(moveItem);
    timers.stopCapturing();
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    expect(timers.count()).toBeGreaterThan(0);

    const addButton = screen.getByRole('button', { name: '칸 추가' });
    act(() => { addButton.focus(); });
    expect(document.activeElement).toBe(addButton);

    timers.flush();
    await settle();
    expect(document.activeElement).toBe(addButton);
  });

  it('C2: expanding detail cancels a waiting hand-off and leaves no focusin listener', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    const surface = mountSurface('a', { visible: true, expanded: false });
    await ready(false);

    const focusListeners = trackFocusInListeners();
    const timers = holdTimers([0]);
    onTestFinished(() => { timers.restore(); focusListeners.restore(); });

    fireEvent.click(screen.getByRole('button', { name: '칸 추가' }));
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });
    expect(timers.count()).toBeGreaterThan(0);
    expect(focusListeners.count()).toBeGreaterThan(0);

    surface.rerender({ visible: true, expanded: true });
    await waitFor(() => { expect(document.querySelector('[data-board-body]')).toHaveAttribute('inert'); });
    expect(focusListeners.count()).toBe(0);

    const before = document.activeElement;
    timers.flush();
    await settle();
    expect(document.activeElement).toBe(before);
    expect(document.activeElement).not.toBe(tabOf('칸 3 · 빈 칸'));
  });

  it('C2: a header command while detail covers the body focuses neither a pane nor the page heading', async () => {
    seedV2(bigBoard(4));
    const surface = mountSurface('a', { visible: true, expanded: false });
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });

    surface.rerender({ visible: true, expanded: true });
    await waitFor(() => { expect(document.querySelector('[data-board-body]')).toHaveAttribute('inert'); });

    const focusListeners = trackFocusInListeners();
    const timers = holdTimers([0, 30]);
    onTestFinished(() => { timers.restore(); focusListeners.restore(); });

    const addButton = screen.getByRole('button', { name: '칸 추가' });
    act(() => { addButton.focus(); });
    expect(document.activeElement).toBe(addButton);

    fireEvent.click(addButton);
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toHaveLength(5); });
    expect(focusListeners.count()).toBe(0);

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).toBe(addButton);
    expect(document.activeElement).not.toBe(document.querySelector('[data-board-heading]'));
    expect(document.activeElement).not.toBe(paneRoot(1));
  });

  it('C3: a second 칸 추가 supersedes an earlier retrying add so the older retry does not steal focus back', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    const addButton = screen.getByRole('button', { name: '칸 추가' });
    fireEvent.click(addButton);
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 3 · 빈 칸'); });

    // Force the first add's initial attempt to miss so it schedules a 30 ms retry.
    const tab3 = tabOf('칸 3 · 빈 칸');
    tab3.setAttribute('hidden', '');
    timers.startCapturing();
    timers.flush(0);
    timers.stopCapturing();
    expect(timers.count(30)).toBeGreaterThan(0);
    tab3.removeAttribute('hidden');

    // Second add focuses its tab before the first add's 30 ms retry runs.
    timers.startCapturing();
    fireEvent.click(addButton);
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toContain('칸 4 · 빈 칸'); });
    timers.startCapturing();
    timers.flush(0);
    timers.stopCapturing();
    expect(document.activeElement).toBe(tabOf('칸 4 · 빈 칸'));

    // Release any remaining retry timers: focus must stay on the second added tab.
    timers.flush(30);
    expect(document.activeElement).toBe(tabOf('칸 4 · 빈 칸'));
  });

  it.each(['pane', 'heading'] as const)('C4: when maximize toggle is unavailable, uninterrupted restore falls back to %s after retries', async destination => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });

    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    timers.stopCapturing();
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });

    const toggle = screen.getByRole('button', { name: '칸 1 최대화' });
    toggle.setAttribute('hidden', '');
    if (destination === 'heading') paneRoot(1).setAttribute('inert', '');

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    if (destination === 'pane') expect(document.activeElement).toBe(paneRoot(1));
    else expect(document.activeElement).toBe(document.querySelector('[data-board-heading]'));
  });

  it('C4: when maximize toggle is unavailable and the person moves focus, fallback does not steal focus', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '칸 1 최대화' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).not.toBeNull(); });

    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    timers.stopCapturing();
    await waitFor(() => { expect(paneRoot(2).closest('[inert]')).toBeNull(); });

    screen.getByRole('button', { name: '칸 1 최대화' }).setAttribute('hidden', '');
    act(() => { tabOf('칸 2 · 베타').focus(); });
    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).toBe(tabOf('칸 2 · 베타'));
  });

  it('C5: superseded dropdown move does not steal focus from a later 칸 닫기 command', async () => {
    seed(boardOf([sheet('a', { layout: '2x2', panes: [alpha(w1), beta(w1), null, beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    openMenu(paneMenu(1));
    const moveItem = await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(moveItem);
    timers.stopCapturing();
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(3); });

    openMenu(paneMenu(3));
    const closeItem = await screen.findByRole('menuitem', { name: '칸 3 닫기' });
    timers.startCapturing();
    fireEvent.click(closeItem);
    timers.stopCapturing();
    await waitFor(() => { expect(tabLabels()).toEqual(['칸 2 · 베타', '칸 1 · 알파', '칸 3 · 베타']); });

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).toBe(tabOf('칸 3 · 베타'));
  });

  it('C5: dropdown move cancelled by expanded detail does not revive after uncover', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    const surface = mountSurface('a', { visible: true, expanded: false });
    await ready(false);

    openMenu(paneMenu(1));
    const moveItem = await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(moveItem);
    timers.stopCapturing();
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });

    surface.rerender({ visible: true, expanded: true });
    await waitFor(() => { expect(document.querySelector('[data-board-body]')).toHaveAttribute('inert'); });

    surface.rerender({ visible: true, expanded: false });
    await waitFor(() => { expect(document.querySelector('[data-board-body]')).not.toHaveAttribute('inert'); });

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).not.toBe(tabOf('칸 1 · 알파'));
  });

  it('C5: dropdown move interrupted by a person destination that then disappears does not take focus', async () => {
    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    openMenu(paneMenu(1));
    const moveItem = await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(moveItem);
    timers.stopCapturing();
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });

    const destination = document.createElement('button');
    destination.type = 'button';
    destination.textContent = 'destination';
    document.body.appendChild(destination);
    onTestFinished(() => destination.remove());

    act(() => { destination.focus(); });
    expect(document.activeElement).toBe(destination);
    act(() => { destination.remove(); });
    expect(document.activeElement).toBe(document.body);

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).not.toBe(tabOf('칸 1 · 알파'));
  });

  it('C6: dropdown move does not steal focus from an item of another real open menu', async () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-board-window-area') ? 1200 : 0;
    });
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-board-window-area') ? 900 : 0;
    });
    onTestFinished(() => { widthSpy.mockRestore(); heightSpy.mockRestore(); resetBoardPresentationForTests(); });

    seed(boardOf([sheet('a', { layout: '1x2', panes: [alpha(w1), beta(w2)] })]));
    mount('/board?sheet=a');
    await ready(false);

    fireEvent.click(screen.getByRole('button', { name: '창으로 보기' }));
    const windowMenuButton = await screen.findByRole('button', { name: '창 메뉴' });
    await ready(false);

    openMenu(paneMenu(1));
    const moveItem = await screen.findByRole('menuitem', { name: '칸 2 묶음으로 옮기기' });
    const timers = holdTimers([0, 30]);
    onTestFinished(() => timers.restore());

    fireEvent.click(moveItem);
    timers.stopCapturing();
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });

    openMenu(windowMenuButton);
    const otherItem = await screen.findByRole('menuitem', { name: '왼쪽 위' });
    act(() => { otherItem.focus(); });
    expect(document.activeElement).toBe(otherItem);

    timers.startCapturing();
    for (let i = 0; i < 12 && timers.count() > 0; i++) timers.flush();
    timers.stopCapturing();

    expect(document.activeElement).toBe(otherItem);
  });
});
