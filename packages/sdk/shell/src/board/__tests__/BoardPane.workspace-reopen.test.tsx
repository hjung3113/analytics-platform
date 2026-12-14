import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisChartFrame, PanelWorkspace, PlatformPage, type PanelWorkspaceLayout } from '@ap/components';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { BOARD_LAYOUT_ENGINE_KEY } from '../layoutEngine';
import { legacyBoard as boardOf, legacySheet as sheet, seedLegacy as seed } from '../__fixtures__/legacyBoard';
// RouteOutlet loads the board lazily (#821); evaluate it up front so a short settle does not race a cold dynamic import.
import '../BoardHost';

function installResizeObserver() {
  class FakeResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const rect = { width: 1200, height: 600, top: 0, left: 0, right: 1200, bottom: 600, x: 0, y: 0 };
      this.callback([{ target, contentRect: rect } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  }
  const previous = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  return () => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previous; };
}

let restoreObserver = () => {};
beforeAll(() => { restoreObserver = installResizeObserver(); });
afterAll(() => { restoreObserver(); });

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const apply = { ...noContext, time: 'apply' as const };
const group = (panels: string[], active?: string): PanelWorkspaceLayout => ({ type: 'group', panels, active });
const PRESETS = [{
  id: 'balanced',
  label: { ko: '기본', en: 'Balanced' },
  layout: {
    type: 'branch' as const,
    dir: 'column' as const,
    sizes: [50, 50],
    children: [group(['trend']), group(['selector', 'detail'], 'selector')],
  },
}];

let modeConfig: 'fit' | 'stack' = 'fit';

function WorkspaceContent() {
  return <PanelWorkspace
    persistKey="reopen-ws"
    label={{ ko: '작업 영역', en: 'Workspace' }}
    initialPreset="balanced"
    initialMode={modeConfig}
    compactBelow={0}
    presets={PRESETS}
    panels={[
      { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, preferredHeight: 320, render: () => <p>trend body</p> },
      { id: 'selector', title: { ko: '선택', en: 'Selector' }, preferredHeight: 320, render: () => <p>selector body</p> },
      { id: 'detail', title: { ko: '상세', en: 'Detail' }, preferredHeight: 320, render: () => <p>detail body</p> },
    ]}
  />;
}

function DropdownWorkspaceMenu() {
  return <PlatformPage><WorkspaceContent /></PlatformPage>;
}

function MergedChartWorkspaceMenu() {
  return <PlatformPage>
    <AnalysisChartFrame chartId="board-merge-chart" title="요약 차트" unit="s" xType="category" series={[]} />
    <WorkspaceContent />
  </PlatformPage>;
}

function Plain() { return <PlatformPage><p>plain body</p></PlatformPage>; }

const entry = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: apply, pageType: 'analysis' as const, features, pageKeys: ['tab'], ...over,
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...entry('home', '/', { component: Plain, features: { ...features, board: false } }), primary: true },
    entry('ws', '/ws', { component: DropdownWorkspaceMenu, label: { ko: '작업', en: 'Work' } }),
    entry('ws-merged', '/ws-merged', { component: MergedChartWorkspaceMenu, label: { ko: '병합 작업', en: 'Merged Work' } }),
    entry('beta', '/beta', { component: Plain, label: { ko: '베타', en: 'Beta' } }),
  ],
});

const pane = (menuId: string) => ({ menuId, params: {}, query: '?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00' });
const sleep = (ms = 350) => act(() => new Promise(resolve => setTimeout(resolve, ms)));

function mount() {
  window.history.replaceState(null, '', '/board?sheet=a');
  const session = testSession(['platform:view']);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><RouteOutlet /></PlatformProvider></I18nProvider>);
}

function workspaceRoot() {
  const element = document.querySelector<HTMLElement>('[data-panel-workspace]');
  if (!element) throw new Error('workspace root not found');
  return element;
}

function workspaceTab(panelId: string) {
  const tab = workspaceRoot().querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${panelId}"]`);
  if (!tab) throw new Error(`workspace tab not found: ${panelId}`);
  return tab;
}

async function hideDetailPanel() {
  const user = userEvent.setup();
  await user.click(workspaceTab('detail'));
  await waitFor(() => expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true'));
  const menuBtn = within(workspaceRoot()).getByRole('button', { name: '상세 동작' });
  await user.click(menuBtn);
  await user.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await waitFor(() => expect(workspaceRoot().querySelector('[role="tab"][data-tab-panel-id="detail"]')).toBeNull());
}

function paneScrollHarness(targetId: string) {
  const paneBody = workspaceRoot().closest<HTMLElement>('[data-pane-body]')!;
  paneBody.style.overflowY = 'auto';
  Object.defineProperty(paneBody, 'clientHeight', { configurable: true, value: 600 });
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => { paneBody.scrollTop = top!; });
  Object.defineProperty(paneBody, 'scrollTo', { configurable: true, value: scrollTo });
  const original = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  rect.mockImplementation(function (this: HTMLElement) {
    if (this === paneBody) return new DOMRect(0, 0, 1200, 600);
    if (this.hasAttribute('data-panel-workspace')) return new DOMRect(0, -paneBody.scrollTop, 1200, 600);
    const target = workspaceRoot().querySelector(`[data-tab-panel-id="${targetId}"]`);
    if (this.matches('.dv-groupview') && target && this.contains(target)) {
      return new DOMRect(0, 460 - paneBody.scrollTop, 1200, 300);
    }
    return original.call(this);
  });
  return { paneBody, scrollTo, restore: () => rect.mockRestore() };
}

async function chooseDropdownItemByKeyboard(trigger: HTMLElement, itemName: string) {
  const user = userEvent.setup();
  trigger.focus();
  await user.keyboard('{Enter}');
  const item = await screen.findByRole('menuitem', { name: itemName });
  item.focus();
  await user.keyboard('{Enter}');
}

beforeEach(() => {
  modeConfig = 'fit';
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
  localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'dock');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('board pane menu keyboard reopen (C7)', () => {
  it('dropdown in fit mode: keyboard reopen restores saved tab group, moves focus to the tab after close, and does not scroll', async () => {
    modeConfig = 'fit';
    seed(boardOf([sheet('a', { layout: '1x2', panes: [pane('ws'), pane('beta')] })]));
    mount();
    await waitFor(() => expect(screen.getByText('trend body')).toBeInTheDocument(), { timeout: 8000 });
    await sleep(60);

    // Move detail into trend's tab group first so saved tab group placement is verified alongside focus.
    const user = userEvent.setup();
    await user.click(workspaceTab('detail'));
    await waitFor(() => expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true'));
    await user.click(within(workspaceRoot()).getByRole('button', { name: '상세 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '추세 묶음으로 옮기기' }));
    await waitFor(() => expect(workspaceTab('detail').closest('.dv-groupview')).toBe(workspaceTab('trend').closest('.dv-groupview')));

    await hideDetailPanel();
    const scroll = paneScrollHarness('detail');
    try {
      const trigger = screen.getAllByRole('button', { name: '칸 1 동작' })[0]!;
      await chooseDropdownItemByKeyboard(trigger, '상세 다시 보기');
      await sleep(350);

      expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true');
      expect(workspaceTab('detail').closest('.dv-groupview')).toBe(workspaceTab('trend').closest('.dv-groupview'));
      expect(workspaceTab('detail')).toHaveFocus();
      expect(scroll.scrollTo).not.toHaveBeenCalled();
    } finally {
      scroll.restore();
    }
  });

  it('dropdown in stack mode: keyboard reopen focuses the tab and aligns its row into view (also clearing saved scroll on maximize exit)', async () => {
    modeConfig = 'stack';
    seed(boardOf([sheet('a', { layout: '1x2', panes: [pane('ws'), pane('beta')] })]));
    mount();
    await waitFor(() => expect(screen.getByText('trend body')).toBeInTheDocument(), { timeout: 8000 });
    await sleep(60);

    await hideDetailPanel();
    const scroll = paneScrollHarness('detail');
    try {
      // Maximize trend from a non-zero scroll offset to ensure reopen clears savedScroll and aligns to detail's row.
      scroll.paneBody.scrollTop = 40;
      fireEvent.click(within(workspaceRoot()).getByRole('button', { name: '추세 최대화' }));
      expect(within(workspaceRoot()).getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
      scroll.paneBody.scrollTop = 0;

      const trigger = screen.getAllByRole('button', { name: '칸 1 동작' })[0]!;
      await chooseDropdownItemByKeyboard(trigger, '상세 다시 보기');
      await sleep(350);

      expect(within(workspaceRoot()).queryByRole('button', { name: '원래 크기로' })).toBeNull();
      expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true');
      expect(workspaceTab('detail').closest('.dv-groupview')).toBe(workspaceTab('selector').closest('.dv-groupview'));
      expect(workspaceTab('detail')).toHaveFocus();
      expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
      expect(scroll.paneBody.scrollTop).toBe(460);
    } finally {
      scroll.restore();
    }
  });

  it('merged chart More in stack mode: keyboard reopen closes the popover, focuses the reopened tab, and aligns its row', async () => {
    modeConfig = 'stack';
    seed(boardOf([sheet('a', { layout: '1x2', panes: [pane('ws-merged'), pane('beta')] })]));
    mount();
    await waitFor(() => expect(screen.getByText('trend body')).toBeInTheDocument(), { timeout: 8000 });
    await sleep(60);

    await hideDetailPanel();
    const scroll = paneScrollHarness('detail');
    try {
      const header = screen.getByRole('tab', { name: '칸 1 · 병합 작업' }).closest<HTMLElement>('.dv-tabs-and-actions-container')!;
      const more = await waitFor(() => within(header).getByRole('button', { name: / 더보기$/ }));
      const user = userEvent.setup();
      more.focus();
      await user.keyboard('{Enter}');
      const dialog = await screen.findByRole('dialog', { name: / 더보기 메뉴$/ });
      const reopenBtn = within(dialog).getByRole('button', { name: '상세 다시 보기' });
      reopenBtn.focus();
      await user.keyboard('{Enter}');
      await sleep(350);

      expect(screen.queryByRole('dialog', { name: / 더보기 메뉴$/ })).toBeNull();
      expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true');
      expect(workspaceTab('detail').closest('.dv-groupview')).toBe(workspaceTab('selector').closest('.dv-groupview'));
      expect(workspaceTab('detail')).toHaveFocus();
      expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
    } finally {
      scroll.restore();
    }
  });

  it('collapsed grid pane: keyboard reopen selects the tab in the retained workspace and leaves focus on the pane menu trigger (C4)', async () => {
    modeConfig = 'fit';
    localStorage.setItem(BOARD_LAYOUT_ENGINE_KEY, 'grid');
    seed(boardOf([sheet('a', { layout: '2x2', panes: [pane('ws'), pane('beta'), null, null] })]));
    mount();
    await waitFor(() => expect(screen.getByText('trend body')).toBeInTheDocument(), { timeout: 8000 });
    await sleep(60);

    await hideDetailPanel();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '칸 1 접기' }));
    const paneBody = workspaceRoot().closest<HTMLElement>('[data-pane-body]')!;
    expect(paneBody).toHaveAttribute('hidden');
    expect(paneBody).toHaveAttribute('inert');

    const trigger = screen.getByRole('button', { name: '칸 1 동작' });
    await chooseDropdownItemByKeyboard(trigger, '상세 다시 보기');
    await sleep(350);

    expect(workspaceTab('detail')).toHaveAttribute('aria-selected', 'true');
    expect(trigger).toHaveFocus();
  });
});
