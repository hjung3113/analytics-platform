import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storedPercent } from '../../../../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { decodeV1Tree } from '../../dock/percent';
import type { DockEdit } from '../../dock/dockTypes';
import { dockRoot } from '../../dock/workspaceGeometry';
import { AnalysisChartFrame } from '../../chart/AnalysisChartFrame';
import { PageDensityProvider } from '../../pageDensity';
import { StrictMode, useContext, useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, type PlatformAdapter, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { applyMotionPreference, DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { WorkspaceCommandsHost, useWorkspaceCommands, type WorkspaceCommand } from '../../dock';
import { dropDockGroup, groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { encodeV1Tree, movePanel } from '../../dock/percent';
import type { DockFloating } from '../../dock/dockTypes';
import { PageFlowContext } from '../../pageFlow';
import { scrollContainerOf } from '../../visibleArea';
import { PanelSettingsDrawer } from '../PanelSettingsDrawer';
import { AnalysisPanelAddContext } from '../PanelAdd';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { readWorkspace } from '../state/read';
import type { WorkspaceSpec } from '../state/types';
import { seedWorkspacePreference, workspacePreferenceRecord } from './workspacePreferenceSeed';

vi.mock('../../chart/EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));

// The props the workspace hands the layout, to play the engine's drop report (a real drop needs engine geometry jsdom has not).
const dockProps = vi.hoisted(() => ({
  current: null as null | { layout: unknown; onEdit: (edit: DockEdit) => void },
  inspectFloating: undefined as ((floating?: DockFloating) => void) | undefined,
}));
vi.mock('../../dock/DockLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../../dock/DockLayout')>();
  return { ...actual, DockLayoutBase: (props: Parameters<typeof actual.DockLayoutBase>[0]) => {
    dockProps.current = { ...props, layout: encodeV1Tree(dockRoot(props.layout)) };
    dockProps.inspectFloating?.(props.floating);
    return <actual.DockLayoutBase {...props} />;
  } };
});

function tabElement(panelId: string) {
  return document.querySelector<HTMLElement>(`[data-tab-panel-id="${panelId}"]`)!;
}

function frameOf(panelId: string) {
  return tabElement(panelId).closest<HTMLElement>('[data-dock-group]')!;
}

function dropTab(source: string, onto: string, position: 'center' | 'top') {
  const target = frameOf(onto).querySelector<HTMLElement>(':scope > .dv-content-container')!;
  const rect = vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 300));
  try {
    fireEvent.dragStart(tabElement(source));
    const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 300, clientY: position === 'center' ? 150 : 10 });
    fireEvent(target, event);
    expect(event.defaultPrevented).toBe(true);
  } finally {
    rect.mockRestore();
  }
}

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

const apply = { ...noContext, time: 'apply' as const };
const features = { export: false, savedView: false, annotate: false, compare: false };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: apply, pageType: 'analysis', features, pageKeys: [] }],
});
const endpoint = defineEndpoint<{ page: number }, { text: string }>({
  id: 'workspace.rows', menuId: 'home', paramKeys: { page: true }, permission: 'platform:view', requiresScope: false, context: { time: 'apply' }, kinds: ['collection'], mergeTimeDomain: false,
});
const PERIOD = '/?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';

const mounts: Record<string, number> = {};
const menuQuery = vi.fn(async () => ({ outcome: 'ok' as const, data: { text: 'row' }, assessments: [{ kind: 'collection' as const, state: 'clear' as const }], trust: null, correlationId: 'c' }));
const setItem = vi.fn();

function Probe({ id }: { id: string }) {
  useEffect(() => { mounts[id] = (mounts[id] ?? 0) + 1; }, [id]);
  return <div data-testid={`probe-${id}`}>probe {id}</div>;
}
/** The query lives above the workspace: a re-arrangement must never reach it. */
function Query() {
  const query = useMenuQuery(endpoint, { page: 1 });
  return <span data-testid="query">{query.status}</span>;
}

const group = (panels: string[], active?: string): PanelWorkspaceLayout => ({ type: 'group', panels, active });
const PANELS: PanelWorkspaceProps['panels'] = [
  { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, render: () => <Probe id="trend" /> },
  { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <Probe id="selector" /> },
  { id: 'detail', title: { ko: '상세', en: 'Detail' }, render: () => <Probe id="detail" /> },
  { id: 'kpi', title: { ko: '지표', en: 'KPI' }, render: () => <Probe id="kpi" /> },
];
const PRESETS: PanelWorkspaceProps['presets'] = [
  { id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: { type: 'branch', dir: 'row', sizes: [1, 3, 1], children: [group(['selector']), { type: 'branch', dir: 'column', sizes: [1, 3], children: [group(['kpi']), group(['trend'])] }, group(['detail'])] } },
  { id: 'focus', label: { ko: '집중', en: 'Focus' }, layout: { type: 'branch', dir: 'row', sizes: [7, 3], children: [group(['trend']), group(['selector', 'detail', 'kpi'])] } },
  { id: 'stack', label: { ko: '쌓기', en: 'Stack' }, layout: group(['trend', 'kpi', 'selector', 'detail'], 'detail') },
];
const BASE: PanelWorkspaceProps = { panels: PANELS, presets: PRESETS, initialPreset: 'balanced', initialMode: 'fit', persistKey: 'main', label: { ko: '작업 영역 패널', en: 'Analysis panels' } };
const KEY = (persistKey = 'main') => `platform:workspace:preference:v2:${JSON.stringify(['u1', 'home', persistKey])}`;
const storedValue = ([key, value]: [string, string]) => storedPercent({ getItem: () => value }, key)!; // O-1 owner decision

let storage: Storage;
let seedStorage: ReturnType<typeof memoryStorage>;
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: { ko: 'u', en: 'u' } } });
// One adapter for every render of a test: a new adapter object is a new session generation and reads again (ADR-0086).
const adapter = testAdapter({ session: () => session, menuQuery: menuQuery as unknown as PlatformAdapter['menuQuery'] });
function shell(children: ReactNode) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Query />{children}</PlatformProvider></I18nProvider>;
}
const mountWorkspace = (props: Partial<PanelWorkspaceProps> = {}) => render(shell(<PanelWorkspace {...BASE} {...props} />));

const baseSpec: WorkspaceSpec = {
  panelIds: PANELS.map(panel => panel.id), primaryId: 'trend', presets: PRESETS,
  initialPreset: BASE.initialPreset, initialMode: 'fit',
};
const save = (
  seed: Parameters<typeof seedWorkspacePreference>[1],
  { spec = baseSpec, key = 'main', scope }: { spec?: WorkspaceSpec; key?: string; scope?: string } = {},
) => seedWorkspacePreference(spec, seed, { storage: seedStorage, key, scope, platform: { user: 'u1', menu: 'home' } });

it.each(['ko', 'en'] as const)('appends translated %s menu declarations on a primary panel after platform actions, selects by keyboard and returns focus', async lang => {
  // The cold DockEngine import runs on the real clock. This menu test has no timer-driven assertions.
  vi.useRealTimers();
  const selected = vi.fn();
  storage.setItem('platform:lang', lang);
  mountWorkspace({ panels: PANELS.map(panel => ({ ...panel, primary: panel.id === 'selector' })), panelMenuItems: () => [{ id: 'recipe', label: { ko: '만든 방법', en: 'Recipe' }, onSelect: selected }] });
  await ready();
  const label = lang === 'ko' ? '선택기 동작' : 'Selector actions';
  const trigger = screen.getByRole('button', { name: label });
  await userEvent.click(trigger);
  const item = await screen.findByRole('menuitem', { name: lang === 'ko' ? '만든 방법' : 'Recipe' });
  expect(screen.queryByRole('menuitem', { name: lang === 'ko' ? 'Recipe' : '만든 방법' })).toBeNull();
  expect(item.previousElementSibling).toHaveAttribute('role', 'separator');
  const items = screen.getAllByRole('menuitem');
  expect(items.at(-1)).toBe(item);
  item.focus();
  await userEvent.keyboard('{Enter}');
  expect(selected).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(trigger).toHaveFocus());
});

const ready = async () => {
  await screen.findAllByRole('tab');
  await waitFor(() => {
    const visible = Array.from(document.querySelectorAll<HTMLElement>('[data-dock-visible="true"]'));
    expect(visible.length).toBeGreaterThan(0);
    visible.forEach(element => { expect(element.closest<HTMLElement>('.dv-render-overlay')?.style.visibility).not.toBe('hidden'); });
  });
  await waitFor(() => { expect(screen.getByTestId('query')).toHaveTextContent('done'); });
};
// Fake timers that also follow the real clock keep `waitFor` and `userEvent` working while the persist debounce is stepped through virtual time.
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const settle = () => advance(30);
const groups = () => groupsOnScreen().map(panels => [...panels].sort());
const sleep = advance;
/** The height mode lives in the toolbar's `⋯` menu (ADR-0130): opens it when it is not open and returns the item. */
const modeItem = async (name: string) => {
  if (!screen.queryByRole('menuitemradio', { name })) await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
  return screen.findByRole('menuitemradio', { name });
};
const choose = async (name: string) => {
  if (name === '화면 맞춤' || name === '아래로 쌓기') await userEvent.click(await modeItem(name));
  else fireEvent.click(await screen.findByRole('radio', { name }));
  await settle();
};
const chooseFromMenu = async (menuButton: string, item: string) => {
  await userEvent.click(screen.getAllByRole('button', { name: menuButton })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
  await settle();
};
const written = () => setItem.mock.calls.filter(([key]) => String(key).startsWith('platform:workspace:')) as [string, string][];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // Polling under fake timers spends virtual time, so the first (cold) mount needs a wider virtual budget than the real one of `test-setup.ts`.
  configure({ asyncUtilTimeout: 10_000 });
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => { vi.advanceTimersByTime(ms); } });
  for (const key of Object.keys(mounts)) delete mounts[key];
  menuQuery.mockClear();
  setItem.mockClear();
  seedStorage = memoryStorage();
  storage = { ...seedStorage, getItem: (key: string) => seedStorage.getItem(key), setItem: (key: string, value: string) => { setItem(key, value); seedStorage.setItem(key, value); } } as Storage;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', PERIOD);
  observer.resize(1200, 600);
});
afterEach(() => { dockProps.inspectFloating = undefined; cleanup(); vi.useRealTimers(); configure({ asyncUtilTimeout: 3000 }); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('PanelWorkspace: remount 0, query 0', () => {
  it('follows the new default on an untouched workspace without replacing retained panels', async () => {
    const app = mountWorkspace({ defaultLayoutRevision: 'normal' });
    await ready();
    const queryCount = menuQuery.mock.calls.length;
    const before = groups();
    const root = screen.getByRole('region', { name: '작업 영역 패널' });
    app.rerender(shell(<PanelWorkspace {...BASE} defaultLayoutRevision="linked" initialPreset="focus" />));
    await waitFor(() => expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]));
    expect(screen.getByRole('region', { name: '작업 영역 패널' })).toBe(root);
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    expect(menuQuery.mock.calls).toHaveLength(queryCount);
    app.rerender(shell(<PanelWorkspace {...BASE} defaultLayoutRevision="normal" />));
    await waitFor(() => expect(groups()).toEqual(before));
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    expect(written()).toEqual([]);
  });

  it.each(['during the opening', 'before the opening'])('keeps a layout arranged %s and gives new answers their own groups', async when => {
    if (when === 'before the opening') save({ preset: 'focus' });
    const app = mountWorkspace({ defaultLayoutRevision: 'normal' });
    await ready();
    if (when === 'during the opening') await choose('집중');
    const preset = { ...PRESETS[0]!, layout: group(['trend', 'selector', 'detail', 'kpi', 'answer1', 'answer2']) };
    const answers = ['answer1', 'answer2'].map(id => ({ id, title: { ko: id, en: id }, placement: { row: 'answers' }, render: () => <Probe id={id} /> }));
    app.rerender(shell(<PanelWorkspace {...BASE} defaultLayoutRevision="linked" panels={[...PANELS, ...answers]} presets={[preset]} />));
    await waitFor(() => expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector'], ['answer1'], ['answer2']]));
    expect(mounts).toMatchObject({ trend: 1, selector: 1, detail: 1, kpi: 1 });
  });

  it('renders the initial preset', async () => {
    mountWorkspace();
    await ready();
    expect(groups()).toEqual([['selector'], ['kpi'], ['trend'], ['detail']].map(panels => [...panels].sort()));
    expect(screen.getByRole('region', { name: '작업 영역 패널' })).toBeInTheDocument();
  });

  it('preset switch, 기본 배치, tab activation, maximize and a move leave every panel mounted and every query uncalled', async () => {
    mountWorkspace();
    await ready();
    const queries = menuQuery.mock.calls.length;
    expect(queries).toBeGreaterThan(0);
    const expectUntouched = () => {
      expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
      expect(menuQuery.mock.calls.length).toBe(queries);
    };

    await choose('집중');
    await waitFor(() => { expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]); });
    expectUntouched();

    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => { expect(groups()).toHaveLength(2); });
    expectUntouched();

    const tab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`)!;
    await userEvent.click(tab('kpi'));
    await settle();
    expect(tab('kpi')).toHaveAttribute('aria-selected', 'true');
    expectUntouched();

    await userEvent.click(screen.getAllByRole('button', { name: '지표 최대화' })[0]!);
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="trend"]')).toHaveAttribute('data-dock-visible', 'false'); });
    expectUntouched();
    await userEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="trend"]')).toHaveAttribute('data-dock-visible', 'true'); });
    expectUntouched();

    await chooseFromMenu('지표 동작', '추세 묶음으로 옮기기');
    await waitFor(() => { expect(groups()).toEqual([['kpi', 'trend'], ['detail', 'selector']]); });
    expectUntouched();
  });

  it('hide then show remounts that panel only, and calls no query', async () => {
    mountWorkspace();
    await ready();
    const queries = menuQuery.mock.calls.length;
    await chooseFromMenu('선택기 동작', '숨기기');
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="selector"]')).toBeNull(); });
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '선택기 다시 보기' }));
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="selector"]')).not.toBeNull(); });
    expect(mounts).toEqual({ trend: 1, selector: 2, detail: 1, kpi: 1 });
    expect(menuQuery.mock.calls.length).toBe(queries);
  });

  it('deletes a consumer-owned panel and returns focus to the primary', async () => {
    function RemovableWorkspace() {
      const [panels, setPanels] = useState(PANELS);
      return <PanelWorkspace {...BASE} panels={panels.map(panel => panel.id === 'selector'
        ? { ...panel, onRemove: () => setPanels(current => current.filter(item => item.id !== panel.id)) }
        : panel)} />;
    }
    render(shell(<RemovableWorkspace />));
    await ready();
    await chooseFromMenu('선택기 동작', '삭제');
    expect(screen.queryByRole('tab', { name: '선택기' })).toBeNull();
    expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('tab', { name: '추세' })).toHaveFocus());
  });

  it('does not offer delete on a declared panel or on the primary panel', async () => {
    mountWorkspace({ panels: PANELS.map(panel => panel.primary || panel.id === 'selector' ? { ...panel, onRemove: vi.fn() } : panel) });
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '추세 동작' }));
    await screen.findByRole('menuitem', { name: '추세 최대화' });
    expect(screen.queryByRole('menuitem', { name: '삭제' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: '상세 동작' }));
    expect(await screen.findByRole('menuitem', { name: '숨기기' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '삭제' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
    expect(await screen.findByRole('menuitem', { name: '삭제' })).toBeInTheDocument();
  });
});

describe('PanelWorkspace: toolbar', () => {
  it('lists the presets with the current one selected, and switches', async () => {
    mountWorkspace();
    await ready();
    const toolbar = screen.getByRole('toolbar', { name: '배치' });
    expect(within(within(toolbar).getByRole('radiogroup', { name: '배치' })).getAllByRole('radio').map(radio => radio.getAttribute('aria-label') ?? radio.textContent)).toEqual(['균형', '집중', '쌓기']);
    expect(within(toolbar).getByRole('radio', { name: '균형' })).toBeChecked();
    await choose('집중');
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '균형' })).not.toBeChecked();
  });

  it('counts the hidden panels (disabled at 0), reopens one, and 기본 배치 brings them all back', async () => {
    mountWorkspace();
    await ready();
    expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
    await chooseFromMenu('선택기 동작', '숨기기');
    await chooseFromMenu('상세 동작', '숨기기');
    await waitFor(() => { expect(screen.getByRole('button', { name: '숨긴 패널 2' })).toBeEnabled(); });
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 2' }));
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['선택기 다시 보기', '상세 다시 보기']);
    await userEvent.click(screen.getByRole('menuitem', { name: '상세 다시 보기' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeInTheDocument(); });
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled(); });
    expect(groups()).toEqual([['selector'], ['kpi'], ['trend'], ['detail']]);
  });

  it('has no 숨기기 on the primary panel, and has it on the others', async () => {
    mountWorkspace();
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '추세 동작' })[0]!);
    await screen.findByRole('menuitem', { name: '추세 최대화' });
    expect(screen.queryByRole('menuitem', { name: '숨기기' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getAllByRole('button', { name: '상세 동작' })[0]!);
    expect(await screen.findByRole('menuitem', { name: '숨기기' })).toBeInTheDocument();
  });

  it('offers split only for a group of two or more panels', async () => {
    mountWorkspace({ initialPreset: 'focus' });
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '추세 동작' })[0]!);
    await screen.findByRole('menuitem', { name: '추세 최대화' });
    expect(screen.queryByRole('menuitem', { name: '오른쪽으로 나누기' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    const tab = document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!;
    await userEvent.click(tab);
    await settle();
    await userEvent.click(screen.getAllByRole('button', { name: '선택기 동작' })[0]!);
    expect(await screen.findByRole('menuitem', { name: '오른쪽으로 나누기' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '아래로 나누기' })).toBeInTheDocument();
  });
});

describe('PanelWorkspace: focus after a panel menu action', () => {
  const tabOf = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`);
  const focusedTab = () => (document.activeElement as HTMLElement | null)?.dataset.tabPanelId;

  it('hide: the tab now active in the group the panel left', async () => {
    mountWorkspace({ initialPreset: 'focus' });
    await ready();
    await userEvent.click(tabOf('selector')!);
    await settle();
    await chooseFromMenu('선택기 동작', '숨기기');
    await waitFor(() => { expect(document.activeElement).toBe(tabOf(focusedTab() ?? 'none')); });
    expect(['detail', 'kpi']).toContain(focusedTab());
  });

  it('hide: the primary\'s tab when the group is gone', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('상세 동작', '숨기기');
    await waitFor(() => { expect(focusedTab()).toBe('trend'); });
  });

  it.each([['오른쪽으로 나누기'], ['아래로 나누기']])('split (%s): the moved panel\'s tab', async item => {
    mountWorkspace({ initialPreset: 'focus' });
    await ready();
    await userEvent.click(tabOf('selector')!);
    await settle();
    await chooseFromMenu('선택기 동작', item);
    await waitFor(() => { expect(focusedTab()).toBe('selector'); });
  });

  it('move into another group: the moved panel\'s tab', async () => {
    mountWorkspace();
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '상세 동작' })[0]!);
    const items = await screen.findAllByRole('menuitem', { name: /묶음으로 옮기기/ });
    await userEvent.click(items[0]!);
    await settle();
    await waitFor(() => { expect(focusedTab()).toBe('detail'); });
  });

  it('show from the hidden list: the shown panel\'s tab', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('상세 동작', '숨기기');
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '상세 다시 보기' }));
    await waitFor(() => { expect(focusedTab()).toBe('detail'); });
  });

  it('show keeps the primary visible and active', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('상세 동작', '숨기기');
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '상세 다시 보기' }));
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="detail"]')).not.toBeNull(); });
    expect(document.querySelector('[data-dock-panel="trend"]')?.getAttribute('data-dock-visible')).toBe('true');
    expect(tabOf('trend')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('PanelWorkspace: stacked width', () => {
  it('turns the preset radios off with a reason while the panels are stacked, and back on after widening', async () => {
    mountWorkspace({ compactPreset: 'stack' });
    await ready();
    expect(screen.getByRole('radio', { name: '집중' })).toBeEnabled();
    observer.resize(600);
    const radios = await screen.findAllByRole('radio');
    await waitFor(() => { radios.forEach(radio => { expect(radio).toBeDisabled(); }); });
    const group = screen.getByRole('radiogroup', { name: '배치' });
    expect(group).toHaveAttribute('aria-describedby');
    expect(document.getElementById(group.getAttribute('aria-describedby')!)).toHaveTextContent('좁은 폭에서는 한 묶음으로 보입니다');
    expect(group.parentElement).toHaveAttribute('title', '좁은 폭에서는 한 묶음으로 보입니다');
    observer.resize(1200);
    await waitFor(() => { expect(screen.getByRole('radio', { name: '집중' })).toBeEnabled(); });
  });

  it('does the same without a compact preset, and the host commands are disabled too', async () => {
    mountWorkspace();
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(screen.getByRole('radio', { name: '집중' })).toBeDisabled(); });
    expect(screen.getByRole('button', { name: '기본 배치' })).toBeEnabled();
  });

  it('names a separator without a Korean particle', async () => {
    mountWorkspace();
    await ready();
    expect(screen.getAllByRole('separator').map(separator => separator.getAttribute('aria-label'))).toContain('선택기 · 지표 사이 너비');
  });
});

describe('PanelWorkspace: commands host', () => {
  let commands: readonly WorkspaceCommand[] = [];
  function Reader() { commands = useWorkspaceCommands(); return null; }
  function Hosted({ show }: { show: boolean }) {
    return <WorkspaceCommandsHost><Reader />{show && <PanelWorkspace {...BASE} />}</WorkspaceCommandsHost>;
  }

  it('draws no toolbar and offers presets, hidden panels and 기본 배치 as commands that change the layout', async () => {
    render(shell(<Hosted show />));
    await ready();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(commands.map(command => [command.id, command.kind, command.label, command.checked])).toEqual([
      ['preset:balanced', 'radio', '균형', true], ['preset:focus', 'radio', '집중', false], ['preset:stack', 'radio', '쌓기', false],
      ['mode:fit', 'radio', '화면 맞춤', true], ['mode:stack', 'radio', '아래로 쌓기', false], ['reset', 'action', '기본 배치', undefined],
    ]);
    await chooseFromMenu('상세 동작', '숨기기');
    await waitFor(() => { expect(commands.map(command => command.id)).toContain('show:detail'); });
    expect(commands.find(command => command.id === 'show:detail')!.label).toBe('상세 다시 보기');
    act(() => { commands.find(command => command.id === 'show:detail')!.run(); });
    await waitFor(() => { expect(commands.map(command => command.id)).not.toContain('show:detail'); });
    act(() => { commands.find(command => command.id === 'preset:focus')!.run(); });
    await waitFor(() => { expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]); });
    expect(commands.find(command => command.id === 'preset:focus')!.checked).toBe(true);
    act(() => { commands.find(command => command.id === 'preset:stack')!.run(); });
    act(() => { commands.find(command => command.id === 'reset')!.run(); });
    await waitFor(() => { expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]); });
    expect(mounts.trend).toBe(1);
  });

  it('clears the commands when the workspace unmounts, and offers none outside a host', async () => {
    const view = render(shell(<Hosted show />));
    await ready();
    expect(commands.length).toBeGreaterThan(0);
    view.rerender(shell(<Hosted show={false} />));
    await waitFor(() => { expect(commands).toEqual([]); });
  });

  it('keeps only the innermost workspace\'s commands; the one it supersedes draws its own toolbar', async () => {
    const inner: PanelWorkspaceProps = { ...BASE, persistKey: 'inner', presets: [PRESETS[0]!, PRESETS[2]!], panels: PANELS.map(panel => ({ ...panel, render: () => <Probe id={`inner-${panel.id}`} /> })) };
    const nested: PanelWorkspaceProps = { ...BASE, panels: [{ ...PANELS[0]!, render: () => <PanelWorkspace {...inner} /> }, ...PANELS.slice(1)] };
    render(shell(<WorkspaceCommandsHost><Reader /><PanelWorkspace {...nested} /></WorkspaceCommandsHost>));
    await waitFor(() => { expect(commands.map(command => command.id)).toEqual(['preset:balanced', 'preset:stack', 'mode:fit', 'mode:stack', 'reset']); });
    expect(screen.getAllByRole('toolbar')).toHaveLength(1);
  });
});

describe('PanelWorkspace: compact', () => {
  const layout = group(['trend', 'selector', 'detail', 'kpi'], 'trend');

  it.each(['layout', 'preset'] as const)('shows the new compact %s after editing the previous arrangement', async target => {
    const next = { compactPreset: 'balanced' } satisfies Partial<PanelWorkspaceProps>;
    const props = target === 'layout' ? { compactLayout: PRESETS[0]!.layout } : next;
    const view = mountWorkspace({ compactLayout: layout });
    await ready();
    observer.resize(600);
    await waitFor(() => expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]));
    await userEvent.click(screen.getByRole('tab', { name: '상세' }));
    expect(screen.getByRole('tab', { name: '상세' })).toHaveAttribute('aria-selected', 'true');
    view.rerender(shell(<PanelWorkspace {...BASE} {...props} />));
    await waitFor(() => expect(groups()).toEqual([['selector'], ['kpi'], ['trend'], ['detail']]));
  });

  it('keeps the compact tab edit when the layout is recreated with equal content', async () => {
    const view = mountWorkspace({ compactLayout: layout });
    await ready();
    observer.resize(600);
    await waitFor(() => expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]));
    await userEvent.click(screen.getByRole('tab', { name: '상세' }));
    view.rerender(shell(<PanelWorkspace {...BASE} compactLayout={structuredClone(layout)} />));
    expect(screen.getByRole('tab', { name: '상세' })).toHaveAttribute('aria-selected', 'true');
  });

  it('isolates compactLayout edits from storage and restores the stored layout when widened', async () => {
    save({ preset: 'focus', mode: 'fit' });
    mountWorkspace({ compactLayout: layout });
    await ready();
    const storedGroups = groups();
    observer.resize(600);
    await waitFor(() => expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]));
    await userEvent.click(screen.getByRole('tab', { name: '상세' }));
    expect(screen.getByRole('tab', { name: '상세' })).toHaveAttribute('aria-selected', 'true');
    observer.resize(1200);
    await waitFor(() => expect(groups()).toEqual(storedGroups));
    await sleep(400);
    expect(written()).toEqual([]);
  });

  it('publishes only the declared presets with a temporary arrangement', async () => {
    let commands: readonly WorkspaceCommand[] = [];
    function Reader() { commands = useWorkspaceCommands(); return null; }
    render(shell(<WorkspaceCommandsHost><Reader /><PanelWorkspace {...BASE} compactLayout={layout} /></WorkspaceCommandsHost>));
    await ready();
    observer.resize(600);
    await waitFor(() => expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]));
    expect(commands.filter(command => command.id.startsWith('preset:')).map(command => command.id))
      .toEqual(PRESETS.map(preset => `preset:${preset.id}`));
    expect(commands.find(command => command.id === 'preset:balanced')?.description).toBe('임시 배치를 표시합니다.');
    expect(commands.find(command => command.id === 'mode:fit')?.description).toBe('임시 배치를 표시합니다.');
  });

  it('F11-2 repairs an edited compact layout when a shared declaration disappears', async () => {
    const panels = PANELS.map(panel => ['selector', 'detail'].includes(panel.id)
      ? { ...panel, placement: { row: panel.id } } : panel);
    const preset = {
      id: 'compact', label: { ko: '좁은 배치', en: 'Compact' },
      layout: { type: 'branch' as const, dir: 'column' as const, sizes: [50, 30, 20],
        children: [group(['trend', 'kpi'], 'kpi'), group(['selector']), group(['detail'])] },
    };
    const props = { ...BASE, panels, initialPreset: preset.id, compactPreset: preset.id, presets: [preset] };
    const view = render(shell(<PanelWorkspace {...props} />));
    await ready();
    observer.resize(600);
    await waitFor(() => expect(document.querySelector('[data-workspace-compact]')).not.toBeNull());
    await chooseFromMenu('지표 동작', '숨기기');
    expect(groups()).toEqual([['trend'], ['selector'], ['detail']]);
    view.rerender(shell(<PanelWorkspace {...props} panels={panels.filter(panel => panel.id !== 'detail')} />));
    await waitFor(() => expect(groups()).toEqual([['trend'], ['selector']]));
    expect(dockProps.current?.layout).toEqual({
      type: 'branch', dir: 'column', sizes: [62.5, 37.5], children: [group(['trend'], 'trend'), group(['selector'], 'selector')],
    });
    expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeInTheDocument();
    observer.resize(1200);
    await waitFor(() => expect(groups()).toEqual([['kpi', 'trend'], ['selector']]));
  });

  it('F11-2 retains the surviving stack height when a shared declaration disappears in compact', async () => {
    const panels = PANELS.filter(panel => panel.id !== 'selector').map(panel => panel.id === 'detail'
      ? { ...panel, placement: { row: 'detail' } } : panel);
    const preset = {
      id: 'compact', label: { ko: '좁은 배치', en: 'Compact' },
      layout: { type: 'branch' as const, dir: 'column' as const, sizes: [62.5, 37.5],
        children: [group(['trend', 'kpi'], 'kpi'), group(['detail'])] },
    };
    save({ mode: 'stack', rows: [500, 300] }, {
      spec: { ...baseSpec, panelIds: panels.map(panel => panel.id), presets: [preset], initialPreset: preset.id },
    });
    const props: PanelWorkspaceProps = { ...BASE, panels, initialMode: 'stack', initialPreset: preset.id, compactPreset: preset.id, presets: [preset] };
    const view = render(shell(<PanelWorkspace {...props} />));
    await ready();
    const rowHeights = () => Array.from(document.querySelectorAll('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow')));
    expect(rowHeights()).toEqual([500, 300]);
    observer.resize(600);
    await waitFor(() => expect(document.querySelector('[data-workspace-compact]')).not.toBeNull());
    await chooseFromMenu('지표 동작', '숨기기');
    view.rerender(shell(<PanelWorkspace {...props} panels={panels.filter(panel => panel.id !== 'detail')} />));
    await waitFor(() => expect(groups()).toEqual([['trend']]));
    observer.resize(1200);
    await waitFor(() => expect(groups()).toEqual([['kpi', 'trend']]));
    expect(rowHeights()).toEqual([500]);
  });

  it('shows the compact preset under compactBelow, stores nothing for what is done there, and returns to the stored layout', async () => {
    mountWorkspace({ compactPreset: 'stack' });
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]); });
    expect(document.querySelector('[data-workspace-compact]')).not.toBeNull();
    await chooseFromMenu('상세 동작', '숨기기');
    await waitFor(() => { expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeInTheDocument(); });
    await sleep(400);
    expect(written()).toEqual([]);
    expect(storage.getItem(KEY())).toBeNull(); // O-1 owner decision
    observer.resize(1200);
    await waitFor(() => { expect(groups()).toEqual([['selector'], ['kpi'], ['trend'], ['detail']]); });
    expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
    expect(document.querySelector('[data-workspace-compact]')).toBeNull();
  });

  it('without a compact preset the panels stack into one tab group, display only', async () => {
    mountWorkspace();
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(document.querySelector('[data-dock-narrow="true"]')).not.toBeNull(); });
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(1); });
    await sleep(400);
    expect(written()).toEqual([]);
    observer.resize(1200);
    await waitFor(() => { expect(document.querySelectorAll('.dv-groupview')).toHaveLength(4); });
  });

  it('honours compactBelow', async () => {
    mountWorkspace({ compactPreset: 'stack', compactBelow: 1400 });
    await waitFor(() => { expect(groups()).toEqual([['detail', 'kpi', 'selector', 'trend']]); });
  });
});

describe('PanelWorkspace: local preference', () => {
  it('restores away edge intent only in the scope where it was set', async () => {
    const app = mountWorkspace({ persistenceScope: 'A' });
    await ready();
    await chooseFromMenu('상세 동작', '위로 접기');
    const edge = () => screen.queryByRole('button', { name: /^상세$/ });
    await waitFor(() => expect(edge()).toBeInTheDocument());
    const away = { panels: PANELS.filter(panel => panel.id !== 'detail'), awayPanels: ['detail'] };
    const open = (scope: string, props?: Partial<PanelWorkspaceProps>) =>
      app.rerender(shell(<PanelWorkspace {...BASE} persistenceScope={scope} {...props} />));
    open('A', away);
    expect(edge()).toBeNull();
    open('B', away);
    open('B');
    await screen.findByRole('tab', { name: '상세' });
    expect(edge()).toBeNull();
    open('A', away);
    expect(edge()).toBeNull();
    open('A');
    await waitFor(() => expect(edge()).toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: '상세' })).toBeNull();
  });

  it('keeps split widths independent for matching panel IDs in two layout scopes (#3001)', async () => {
    const view = mountWorkspace({ persistenceScope: 'A' });
    await ready();
    const first = () => screen.getByRole('separator', { name: '선택기 · 지표 사이 너비' });
    const original = first().getAttribute('aria-valuenow');
    fireEvent.keyDown(first(), { key: 'ArrowRight' });
    const resized = first().getAttribute('aria-valuenow');
    expect(resized).not.toBe(original);
    window.dispatchEvent(new Event('pagehide'));
    view.rerender(shell(<PanelWorkspace {...BASE} persistenceScope="B" />));
    await waitFor(() => expect(first()).toHaveAttribute('aria-valuenow', original));
    view.rerender(shell(<PanelWorkspace {...BASE} persistenceScope="A" />));
    await waitFor(() => expect(first()).toHaveAttribute('aria-valuenow', resized));
  });

  it('switches the layout scope without remounting a panel, writing the left scope first and applying each scope its own layout (#3128)', async () => {
    const view = mountWorkspace({ persistenceScope: 'A' });
    await ready();
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    const first = () => screen.getByRole('separator', { name: '선택기 · 지표 사이 너비' });
    const original = first().getAttribute('aria-valuenow');
    fireEvent.keyDown(first(), { key: 'ArrowRight' });
    const resized = first().getAttribute('aria-valuenow');
    expect(resized).not.toBe(original);
    // No pagehide: the change is still waiting for its delayed write when the scope moves on.
    view.rerender(shell(<PanelWorkspace {...BASE} persistenceScope="B" />));
    await waitFor(() => expect(first()).toHaveAttribute('aria-valuenow', original));
    view.rerender(shell(<PanelWorkspace {...BASE} persistenceScope="A" />));
    await waitFor(() => expect(first()).toHaveAttribute('aria-valuenow', resized));
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
  });

  it('opens a saved scope with another panel set in one render: its saved hidden panel stays hidden, kept panels stay mounted, nothing is written (#3128)', async () => {
    save({
      preset: 'focus', layout: group(['trend', 'selector', 'detail']), commands: [{ type: 'hide', panelId: 'detail' }],
    }, { spec: { ...baseSpec, panelIds: ['trend', 'selector', 'detail'] }, scope: 'B' });
    setItem.mockClear();
    const view = mountWorkspace({ persistenceScope: 'A' });
    await ready();
    view.rerender(shell(<PanelWorkspace {...BASE} panels={PANELS.filter(panel => panel.id !== 'kpi')} persistenceScope="B" />));
    await waitFor(() => { expect(groups()).toEqual([['selector', 'trend']]); });
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    expect(mounts).toMatchObject({ trend: 1, selector: 1 });
    await sleep(400);
    window.dispatchEvent(new Event('pagehide'));
    expect(written()).toEqual([]);
  });

  it('retains eight most recently written layout scopes and starts an evicted scope from the unscoped preference (#3001)', async () => {
    save({ preset: 'focus', layout: group(['trend', 'selector', 'detail', 'kpi']) });
    const view = mountWorkspace({ persistenceScope: '0' });
    await ready();
    const at = (scope: number) => view.rerender(shell(<PanelWorkspace {...BASE} persistenceScope={String(scope)} />));
    for (let scope = 0; scope < 8; scope += 1) {
      at(scope);
      await choose('쌓기');
      window.dispatchEvent(new Event('pagehide'));
    }
    at(0);
    expect(screen.getByRole('radio', { name: '쌓기' })).toBeChecked();
    await choose('균형');
    window.dispatchEvent(new Event('pagehide'));
    at(8);
    await choose('쌓기');
    window.dispatchEvent(new Event('pagehide'));
    at(1);
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    at(0);
    expect(screen.getByRole('radio', { name: '균형' })).toBeChecked();
    at(2);
    expect(screen.getByRole('radio', { name: '쌓기' })).toBeChecked();
  });

  it('keeps the height declaration of a hidden panel and prunes a departed one on a scoped write (#3001)', async () => {
    save({ mode: 'stack', layout: group(['trend', 'selector', 'kpi', 'detail']), commands: [{ type: 'hide', panelId: 'detail' }] }, {
      scope: 'A',
      spec: {
        ...baseSpec, panelIds: [...baseSpec.panelIds, 'departed'],
        preferredHeights: new Map([['departed', 500], ['detail', 420]]),
        rowPreferred: () => 500,
      },
    });
    mountWorkspace({
      persistenceScope: 'A',
      panels: PANELS.map(panel => panel.id === 'detail' ? { ...panel, preferredHeight: 420 } : panel),
    });
    await ready();
    await choose('집중');
    window.dispatchEvent(new Event('pagehide'));
    const [[, state]] = JSON.parse(storage.getItem(`${KEY()}:scopes`)!); // O-1 owner decision
    expect(storedValue([`${KEY()}:scopes`, state]).preferredSeen).toEqual({ detail: 420 }); // O-1 owner decision
  });

  it('writes under the workspace tuple key once, 300 ms after the last of several changes', async () => {
    mountWorkspace();
    await ready();
    await choose('집중');
    await choose('쌓기');
    expect(written()).toEqual([]);
    await waitFor(() => { expect(written()).toHaveLength(1); }, { timeout: 1000 });
    await sleep(400);
    expect(written()).toHaveLength(1);
    const [key, value] = written()[0]!;
    expect(key).toBe(KEY()); // O-1 owner decision
    expect(storedValue([key, value])).toMatchObject({ v: 1, preset: 'stack', hidden: [] }); // O-1 owner decision
  });

  it('flushes on unmount and on pagehide without waiting', async () => {
    const view = mountWorkspace();
    await ready();
    await choose('집중');
    expect(written()).toEqual([]);
    window.dispatchEvent(new Event('pagehide'));
    expect(written()).toHaveLength(1);
    await choose('쌓기');
    view.unmount();
    expect(written()).toHaveLength(2);
    expect(storedValue(written()[1]!)).toMatchObject({ preset: 'stack' }); // O-1 owner decision
  });

  it('restores the stored state on mount without any query, and never stores maximize', async () => {
    save({
      preset: 'focus', layout: { type: 'branch', dir: 'row', sizes: [60, 40], children: [group(['trend']), group(['selector', 'kpi', 'detail'], 'kpi')] },
      commands: [{ type: 'hide', panelId: 'detail' }],
    });
    setItem.mockClear();
    mountWorkspace();
    await ready();
    expect(groups()).toEqual([['trend'], ['kpi', 'selector']]);
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
    const queries = menuQuery.mock.calls.length;
    await userEvent.click(screen.getAllByRole('button', { name: '추세 최대화' })[0]!);
    await sleep(400);
    expect(written()).toEqual([]);
    expect(menuQuery.mock.calls.length).toBe(queries);
  });

  it('repairs a corrupt stored value', async () => {
    const record = workspacePreferenceRecord(baseSpec, {});
    storage.setItem(KEY(), JSON.stringify(record).slice(0, -1));
    mountWorkspace();
    await ready();
    expect(groups()).toHaveLength(4);
    storage.setItem(KEY(), JSON.stringify({ ...(record as object), version: 9 }));
  });

  it('works when storage throws on read and on write', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } });
    const view = mountWorkspace();
    await ready();
    await choose('집중');
    await waitFor(() => { expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]); });
    await sleep(400);
    expect(() => { view.unmount(); }).not.toThrow();
  });

  it('keeps the state in memory when the screen has no routed menu', async () => {
    window.history.replaceState(null, '', '/nowhere');
    mountWorkspace();
    await screen.findAllByRole('tab');
    await choose('집중');
    await sleep(400);
    expect(written()).toEqual([]);
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
  });

  it('restores each persistKey on its own: L1 → L2 → L3 → L2 → L3', async () => {
    save({ preset: 'focus' }, { key: 'l2' });
    save({ preset: 'stack', commands: [{ type: 'hide', panelId: 'detail' }] }, { key: 'l3' });
    setItem.mockClear();
    const view = mountWorkspace({ persistKey: 'l1' });
    await ready();
    const queries = menuQuery.mock.calls.length;
    const expectKey = async (persistKey: string, preset: string, hidden: number) => {
      view.rerender(shell(<PanelWorkspace {...BASE} persistKey={persistKey} />));
      await waitFor(() => { expect(screen.getByRole('radio', { name: preset })).toBeChecked(); });
      expect(screen.getByRole('button', { name: `숨긴 패널 ${hidden}` })).toBeInTheDocument();
    };
    await expectKey('l1', '균형', 0);
    await expectKey('l2', '집중', 0);
    await expectKey('l3', '쌓기', 1);
    await expectKey('l2', '집중', 0);
    await expectKey('l3', '쌓기', 1);
    expect(menuQuery.mock.calls.length).toBe(queries);
    expect(written()).toEqual([]);
  });

  it('per drill step (#2397): each step declares its own panels, presets and persistKey; a step-only panel never shows elsewhere and each step restores its own layout', async () => {
    // Step 1 has no detail panel (it cannot answer there); step 2 adds it and arranges differently.
    const STEP1: Partial<PanelWorkspaceProps> = { persistKey: 'step1', panels: PANELS.filter(panel => panel.id !== 'detail'), presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: { type: 'branch', dir: 'row', sizes: [1, 2], children: [group(['selector']), group(['trend', 'kpi'])] } }] };
    const STEP2: Partial<PanelWorkspaceProps> = { persistKey: 'step2', panels: PANELS, presets: [PRESETS[1]!], initialPreset: 'focus' };
    save({
      preset: 'focus', layout: { type: 'branch', dir: 'row', sizes: [60, 40], children: [group(['trend']), group(['selector', 'detail', 'kpi'])] },
      commands: [{ type: 'hide', panelId: 'kpi' }],
    }, { key: 'step2' });
    setItem.mockClear();
    const view = mountWorkspace(STEP1);
    await ready();
    const queries = menuQuery.mock.calls.length;
    const atStep = async (step: Partial<PanelWorkspaceProps>, expected: string[][]) => {
      view.rerender(shell(<PanelWorkspace {...BASE} {...step} />));
      await waitFor(() => { expect(groups()).toEqual(expected); });
    };
    await atStep(STEP1, [['selector'], ['kpi', 'trend']]);
    expect(screen.queryByRole('tab', { name: /상세/ })).toBeNull();
    await atStep(STEP2, [['trend'], ['detail', 'selector']]);
    expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeInTheDocument();
    await atStep(STEP1, [['selector'], ['kpi', 'trend']]);
    expect(screen.queryByRole('tab', { name: /상세/ })).toBeNull();
    await atStep(STEP2, [['trend'], ['detail', 'selector']]);
    // Moving between steps reads only; the query above the workspace is not touched.
    expect(written()).toEqual([]);
    expect(menuQuery.mock.calls.length).toBe(queries);
  });

  it('follows the stored panel set when a panel was added since: it joins the primary\'s group', async () => {
    save({
      layout: { type: 'branch', dir: 'row', sizes: [50, 50], children: [group(['trend']), group(['selector', 'detail'])] },
    }, { spec: { ...baseSpec, panelIds: ['trend', 'selector', 'detail'] } });
    mountWorkspace();
    await ready();
    expect(groups()).toEqual([['kpi', 'trend'], ['detail', 'selector']]);
  });
});

describe('PanelWorkspace: identifiers', () => {
  it('reports a bad persistKey or panel id in development, and still renders', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mountWorkspace({ persistKey: 'Bad Key', panels: [{ ...PANELS[0]!, id: 'Trend' }, ...PANELS.slice(1)] });
    await screen.findAllByRole('tab');
    expect(error.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/persistKey "Bad Key"/);
    expect(error.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/panel id "Trend"/);
    error.mockRestore();
  });

  it('accepts a camelCase panel id, as declared panel keys are, and still reports ids that can hold data', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const problems = () => error.mock.calls.map(call => String(call[0])).filter(text => text.includes('[PanelWorkspace]')).join('\n');
    const withId = (id: string) => [{ ...PANELS[0]!, id }, ...PANELS.slice(1)];
    const view = mountWorkspace({ panels: withId('equipmentDays') });
    await screen.findAllByRole('tab');
    expect(problems()).toBe('');
    view.unmount();
    mountWorkspace({ panels: withId('unit 1/설비') });
    await screen.findAllByRole('tab');
    expect(problems()).toMatch(/panel id "unit 1\/설비"/);
    error.mockRestore();
  });

  it('reports a workspace without exactly one primary panel', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mountWorkspace({ panels: PANELS.map(panel => ({ ...panel, primary: undefined })) });
    await screen.findAllByRole('tab');
    expect(error.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/exactly one panel must be primary/);
    error.mockRestore();
  });
});

describe('PanelWorkspace: primary panel marker', () => {
  const primaryBodies = () => Array.from(document.querySelectorAll('[data-workspace-primary]')).map(body => body.getAttribute('data-dock-panel'));
  const withPrimary = (id: string) => PANELS.map(panel => ({ ...panel, primary: panel.id === id }));

  it.each(['trend', 'selector'])('marks only the body of the primary panel %s', async id => {
    mountWorkspace({ panels: withPrimary(id) });
    // Other bodies are drawn too and stay unmarked.
    await waitFor(() => {
      expect(primaryBodies()).toEqual([id]);
      expect(document.querySelectorAll('[data-dock-panel]').length).toBeGreaterThan(1);
    });
  });

  it('follows primary to another panel', async () => {
    const view = mountWorkspace({ panels: withPrimary('trend') });
    await waitFor(() => { expect(primaryBodies()).toEqual(['trend']); });
    view.rerender(shell(<PanelWorkspace {...BASE} panels={withPrimary('detail')} />));
    await waitFor(() => { expect(primaryBodies()).toEqual(['detail']); });
  });
});

describe('PanelWorkspace: panel titles', () => {
  it('lets a panel remount-free change its content: state above the workspace survives a preset switch', async () => {
    function Counting() {
      const [count, setCount] = useState(0);
      return <button type="button" onClick={() => { setCount(value => value + 1); }}>count {count}</button>;
    }
    mountWorkspace({ panels: [{ ...PANELS[0]!, render: () => <Counting /> }, ...PANELS.slice(1)] });
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'count 0' }));
    await choose('집중');
    expect(screen.getByRole('button', { name: 'count 1' })).toBeInTheDocument();
  });
});

describe('PanelWorkspace: height mode (#686)', () => {
  const COLUMN: PanelWorkspaceProps['presets'][number] = {
    id: 'column', label: { ko: '세로', en: 'Column' },
    layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend']), { type: 'branch', dir: 'row', sizes: [1, 1], children: [group(['selector']), group(['detail'])] }, group(['kpi'])] },
  };
  const ROWS_PROPS: Partial<PanelWorkspaceProps> = { presets: [COLUMN, ...PRESETS], initialPreset: 'column' };
  const rowSeparators = () => Array.from(document.querySelectorAll<HTMLElement>('[data-dock-row-separator]'));
  const rowHeights = () => rowSeparators().map(separator => Number(separator.getAttribute('aria-valuenow')));
  const lastStored = () => storedValue(written().at(-1)!); // O-1 owner decision
  const workspace = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
  const columnSpec: WorkspaceSpec = { ...baseSpec, presets: [COLUMN, ...PRESETS], initialPreset: COLUMN.id };
  const sharedRows = [{ id: 'shared', panels: ['selector', 'detail'] }];
  const saveStack = (rows: readonly (number | 'auto')[], spec = columnSpec, scope?: string) =>
    save({ mode: 'stack', rows }, { spec, scope });

  it('offers the mode in the `⋯` menu at the end of the toolbar, not as a radio group; fit is checked here as the BASE starts fitted', async () => {
    mountWorkspace(ROWS_PROPS);
    await ready();
    expect(screen.queryByRole('radiogroup', { name: '높이 방식' })).toBeNull();
    expect(screen.getByRole('radio', { name: '세로' })).toBeChecked();
    expect(await modeItem('화면 맞춤')).toBeChecked();
    expect(await modeItem('아래로 쌓기')).not.toBeChecked();
    expect(within(screen.getByRole('menu')).getByText('높이 방식')).toBeInTheDocument();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
    expect(document.querySelector('[data-dock-rows]')).toBeNull();
    expect(rowSeparators()).toEqual([]);
  });

  it('the `⋯` is the last control of the toolbar row and returns focus to itself after a choice', async () => {
    mountWorkspace(ROWS_PROPS);
    await ready();
    const more = screen.getByRole('button', { name: '높이 방식' });
    expect(more).toHaveAttribute('title', '높이 방식');
    const toolbar = screen.getByRole('toolbar');
    expect(Array.from(toolbar.querySelectorAll('button')).at(-1)).toBe(more);
    await userEvent.click(await modeItem('아래로 쌓기'));
    await waitFor(() => { expect(more).toHaveFocus(); });
  });

  it('switching to 아래로 쌓기 gives each row its px, stores mode and rows, keeps the preset, and remounts and queries nothing; switching back is fit again', async () => {
    mountWorkspace(ROWS_PROPS);
    await ready();
    const queries = menuQuery.mock.calls.length;
    await choose('아래로 쌓기');
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack'); });
    // Fit gave 600 px; three rows need 3 x 360: the entering height is the larger one, split by share.
    expect(rowHeights()).toEqual([360, 360, 360]);
    expect(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-height')).toBe('1080px');
    expect(screen.getByRole('radio', { name: '세로' })).toBeChecked();
    await sleep(400);
    expect(lastStored()).toMatchObject({ preset: 'column', mode: 'stack', rows: [360, 360, 360] });
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    await choose('화면 맞춤');
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit'); });
    expect(document.querySelector('[data-dock-rows]')).toBeNull();
    await sleep(400);
    expect(lastStored().mode).toBeUndefined();
    expect(lastStored().rows).toBeUndefined();
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    expect(menuQuery.mock.calls.length).toBe(queries);
  });

  it('restores a stored stack workspace at once: rows in px, no mode switch needed', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack');
    expect(rowHeights()).toEqual([300, 400, 500]);
    expect(await modeItem('아래로 쌓기')).toBeChecked();
    expect(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-height')).toBe('1200px');
  });

  it.each([
    { saved: [800, 360, 360], displayed: [600, 360, 360] },
    { saved: [800, 740, 680], displayed: [600, 600, 600] },
  ])('clamps restored rows for display only and reopens with the saved height on a taller screen ($saved)', async ({ saved, displayed }) => {
    vi.stubGlobal('innerHeight', 600);
    try {
      saveStack(saved);
      const view = mountWorkspace(ROWS_PROPS);
      await ready();
      await waitFor(() => { expect(rowHeights()).toEqual(displayed); });
      await sleep(400);
      expect(written()).toEqual([]);
      const writes = written().length;
      vi.stubGlobal('innerHeight', 300);
      fireEvent(window, new Event('resize'));
      await settle();
      expect(rowHeights()).toEqual(displayed);
      await sleep(400);
      expect(written().length).toBe(writes);

      view.unmount();
      vi.stubGlobal('innerHeight', 1000);
      mountWorkspace(ROWS_PROPS);
      await ready();
      await waitFor(() => { expect(rowHeights()).toEqual(saved); });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Through the host commands: the toolbar's own radio does not run a preset that is already checked.
  it.each(['reset', 'preset:column'])('removes the opening height limit on the %s command even when the stored arrangement is already that one, and writes nothing', async id => {
    let commands: readonly WorkspaceCommand[] = [];
    function Reader() { commands = useWorkspaceCommands(); return null; }
    const run = async (command: string) => { act(() => { commands.find(item => item.id === command)!.run(); }); await settle(); };
    vi.stubGlobal('innerHeight', 1000);
    try {
      const props: Partial<PanelWorkspaceProps> = { ...ROWS_PROPS, initialMode: 'stack',
        panels: PANELS.map(panel => panel.id === 'trend' ? { ...panel, preferredHeight: 760 } : panel) };
      const mountHosted = () => render(shell(<WorkspaceCommandsHost><Reader /><PanelWorkspace {...BASE} {...props} /></WorkspaceCommandsHost>));
      const view = mountHosted();
      await ready();
      await run('preset:focus');
      await run('preset:column');
      await sleep(400);
      const full = rowHeights();
      expect(full).toEqual([800, 360, 360]);
      expect(lastStored().rows).toEqual(full);

      view.unmount();
      vi.stubGlobal('innerHeight', 600);
      mountHosted();
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([600, ...full.slice(1)]));
      vi.stubGlobal('innerHeight', 1000);
      fireEvent(window, new Event('resize'));
      await settle();
      expect(rowHeights()[0]).toBe(600);
      const writes = written().length;
      await run(id);
      expect(rowHeights()).toEqual(full);
      await sleep(400);
      fireEvent(window, new Event('pagehide'));
      expect(written()).toHaveLength(writes);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { position: 'center', groupOrder: [['selector', 'trend'], ['detail']], canonical: [400, 800], displayed: [400, 600] },
    { position: 'top', groupOrder: [['selector'], ['trend'], ['detail']], canonical: [800, 400, 800], displayed: [800, 400, 600] },
  ] as const)('keeps the cap on the surviving row after a tab drop ($position) and releases it on resize', async ({
    position, groupOrder, canonical, displayed,
  }) => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const preset = { ...COLUMN, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1],
        children: [group(['trend']), group(['selector', 'detail'])] } };
      const panels = PANELS.filter(panel => panel.id !== 'kpi').map(panel =>
        position === 'top' && panel.id === 'selector' ? { ...panel, preferredHeight: 760 } : panel);
      const props = { panels, presets: [preset], initialPreset: preset.id };
      saveStack([400, 800], { ...columnSpec, ...props, panelIds: panels.map(panel => panel.id) });
      mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 600]));

      vi.stubGlobal('innerHeight', 800);
      fireEvent(window, new Event('resize'));
      await waitFor(() => expect(rowSeparators().at(-1)).toHaveAttribute('aria-valuemax', '800'));
      dropTab('selector', 'trend', position);
      expect(groups()).toEqual(groupOrder);
      expect(rowHeights()).toEqual(displayed);
      fireEvent(window, new Event('pagehide'));
      expect(lastStored().rows).toEqual(canonical);

      // Request the original canonical height. The display cap must go away
      // even though the requested height leaves the saved bytes unchanged.
      const separator = rowSeparators().at(-1)!;
      separator.focus();
      await userEvent.keyboard('{End}');
      expect(rowHeights()).toEqual(canonical);
      await userEvent.keyboard('{ArrowUp}');
      expect(rowHeights()).toEqual([...canonical.slice(0, -1), 776]);
      fireEvent(window, new Event('pagehide'));
      expect(lastStored().rows).toEqual([...canonical.slice(0, -1), 776]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('allocates a fresh height when a tab splits off a shared row', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const preset = { ...COLUMN, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1],
        children: [group(['trend']), { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1],
          children: [group(['selector']), group(['detail'])] }] } };
      const panels = PANELS.filter(panel => panel.id !== 'kpi').map(panel =>
        panel.id === 'trend' ? panel : { ...panel, placement: { row: 'details' } });
      const props = { panels, presets: [preset], initialPreset: preset.id };
      saveStack([400, 840], {
        ...columnSpec, ...props, panelIds: panels.map(panel => panel.id),
        sharedRows: [{ id: 'details', panels: ['selector', 'detail'] }],
      });
      mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 600]));

      dropTab('selector', 'trend', 'top');
      expect(groups()).toEqual([['selector'], ['trend'], ['detail']]);
      expect(rowHeights()).toEqual([360, 400, 600]);
      fireEvent(window, new Event('pagehide'));
      const saved = JSON.parse(written().at(-1)![1]);
      expect(saved.layout.rows.map((row: { px: number }) => row.px)).toEqual([360, 400, 840]);
      expect(saved.sharedRows).toEqual({ details: { height: 840 } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('remembered shared height in a smaller viewport', () => {
    const preset = { ...COLUMN, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1],
      children: [group(['trend', 'kpi']), { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1],
        children: [group(['selector']), group(['detail'])] }] } };
    const panels = PANELS.map(panel =>
      panel.id === 'selector' || panel.id === 'detail' ? { ...panel, placement: { row: 'details' } } : panel);
    const props = { panels, presets: [preset], initialPreset: preset.id };
    const spec = { ...baseSpec, ...props, sharedRows: [{ id: 'details', panels: ['selector', 'detail'] }] };

    it('restores 840 px when shared panels return after a viewport-bounded stack entry', async () => {
      vi.stubGlobal('innerHeight', 600);
      saveStack([400, 840], spec);
      const view = mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 600]));

      await choose('화면 맞춤');
      await choose('아래로 쌓기');
      expect(rowHeights().at(-1)).toBe(600);
      view.rerender(shell(<PanelWorkspace {...BASE} {...props} panels={panels.filter(panel => !panel.placement)} />));
      await waitFor(() => expect(rowHeights()).toHaveLength(1));
      vi.stubGlobal('innerHeight', 1000);
      fireEvent(window, new Event('resize'));
      await waitFor(() => expect(rowSeparators()[0]).toHaveAttribute('aria-valuemax', '1000'));
      view.rerender(shell(<PanelWorkspace {...BASE} {...props} />));
      fireEvent(window, new Event('pagehide'));

      expect(JSON.parse(written().at(-1)![1]).sharedRows.details.height).toBe(840);
      expect(rowHeights().at(-1)).toBe(840);
    });

    it('retains 840 px through a tab edit when the saved shared row omits px', async () => {
      vi.stubGlobal('innerHeight', 600);
      saveStack([400, 840], spec);
      const record = JSON.parse(seedStorage.getItem(KEY())!);
      delete record.layout.rows[1].px;
      seedStorage.setItem(KEY(), JSON.stringify(record));
      const view = mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 600]));

      const tab = screen.getByRole('tab', { name: '지표', selected: false });
      tab.focus();
      await userEvent.keyboard('{Enter}');
      fireEvent(window, new Event('pagehide'));
      expect(written()).toHaveLength(1);
      const saved = JSON.parse(written().at(-1)![1]);
      view.unmount();

      vi.stubGlobal('innerHeight', 1000);
      mountWorkspace(props);
      await ready();
      expect(saved.sharedRows.details.height).toBe(840);
      expect(saved.layout.rows.map((row: { px?: number }) => row.px)).toEqual([400, 840]);
      await waitFor(() => expect(rowHeights()).toEqual([400, 840]));
    });

    it('recovers omitted shared row pixels after a departure and an ordinary tab arrival', async () => {
      vi.stubGlobal('innerHeight', 600);
      const savedPreset = { ...preset, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1],
        children: [group(['trend', 'kpi']), { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1],
          children: [group(['detail']), group(['gone'])] }] } };
      saveStack([400, 840], {
        ...spec, presets: [savedPreset], panelIds: ['trend', 'kpi', 'detail', 'gone'],
        sharedRows: [{ id: 'details', panels: ['detail', 'gone'] }],
      });
      const record = JSON.parse(seedStorage.getItem(KEY())!);
      delete record.layout.rows[1].px;
      expect(record.sharedRows).toEqual({ details: { height: 840 } });
      seedStorage.setItem(KEY(), JSON.stringify(record));

      const currentPanels = PANELS.map(panel =>
        panel.id === 'detail' ? { ...panel, placement: { row: 'details' } } : panel);
      const currentProps = { ...props, panels: currentPanels };
      const view = mountWorkspace(currentProps);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 600]));
      expect(groups()).toEqual([['kpi', 'selector', 'trend'], ['detail']]);
      expect(written()).toEqual([]);

      const tab = screen.getByRole('tab', { name: '지표', selected: false });
      tab.focus();
      await userEvent.keyboard('{Enter}');
      fireEvent(window, new Event('pagehide'));
      expect(written()).toHaveLength(1);
      const saved = JSON.parse(written().at(-1)![1]);
      expect(saved.sharedRows.details.height).toBe(840);
      expect(saved.layout.rows.map((row: { px?: number }) => row.px)).toEqual([400, 840]);
      view.unmount();

      vi.stubGlobal('innerHeight', 1000);
      mountWorkspace(currentProps);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([400, 840]));
    });
  });

  it('keeps the destination uncapped when a whole capped group moves into an equally tall row', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const preset = { ...COLUMN, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1],
        children: [group(['selector', 'detail']), group(['trend'])] } };
      const panels = PANELS.filter(panel => panel.id !== 'kpi');
      const props = { panels, presets: [preset], initialPreset: preset.id };
      saveStack([800, 800], { ...columnSpec, ...props, panelIds: panels.map(panel => panel.id) });
      mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([600, 600]));

      vi.stubGlobal('innerHeight', 800);
      fireEvent(window, new Event('resize'));
      const destination = rowSeparators()[1]!;
      await waitFor(() => expect(destination).toHaveAttribute('aria-valuemax', '800'));
      destination.focus();
      await userEvent.keyboard('{End}');
      expect(rowHeights()).toEqual([600, 800]);

      await dropDockGroup(frameOf('selector'), frameOf('trend'), { position: 'center' });
      expect(groups()).toEqual([['detail', 'selector', 'trend']]);
      expect(rowHeights()).toEqual([800]);
      fireEvent(window, new Event('pagehide'));
      expect(lastStored().rows).toEqual([800]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['before measurement', 'with a measured viewport'] as const)(
    'reconstructs all row px on repair %s and saves the full shared height after activation', async measurement => {
      vi.stubGlobal('innerHeight', 600);
      try {
        const preset = { ...COLUMN, layout: { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1, 1],
          children: [group(['trend', 'selector']), group(['detail']), group(['kpi'])] } };
        const panels = PANELS.map(panel => panel.id === 'detail' ? { ...panel, placement: { row: 'details' } } : panel);
        const spec = { ...columnSpec, presets: [preset], sharedRows: [{ id: 'details', panels: ['detail'] }] };
        const props = { panels, presets: [preset], initialPreset: preset.id };
        const seed = workspacePreferenceRecord(spec, { mode: 'stack', rows: [440, 840, 470] }) as {
          layout: { rows: { px: number }[] };
        };
        seed.layout.rows[0]!.px = -1;
        const bytes = JSON.stringify(seed);
        const measured = measurement === 'with a measured viewport';
        let key = KEY();
        if (measured) {
          saveStack([400, 400, 400], spec, 'previous');
          saveStack([440, 840, 470], spec, 'repaired');
          key += ':scopes';
          const index = JSON.parse(seedStorage.getItem(key)!) as [string, string][];
          index.find(([scope]) => scope === 'repaired')![1] = bytes;
          seedStorage.setItem(key, JSON.stringify(index));
        } else {
          seedStorage.setItem(key, bytes);
        }
        const view = mountWorkspace({ ...props, persistenceScope: measured ? 'previous' : undefined });
        await ready();
        if (measured) {
          await waitFor(() => expect(rowHeights()).toEqual([400, 400, 400]));
          view.rerender(shell(<PanelWorkspace {...BASE} {...props} persistenceScope="repaired" />));
        }
        await waitFor(() => expect(rowHeights()).toEqual([360, 600, 360]));
        expect(written()).toEqual([]);
        const tab = screen.getByRole('tab', { name: '선택기' });
        tab.focus();
        await userEvent.keyboard('{Enter}');
        fireEvent(window, new Event('pagehide'));
        expect(written()).toHaveLength(1);
        const stored = seedStorage.getItem(key)!;
        const saved = JSON.parse(measured ? new Map<string, string>(JSON.parse(stored)).get('repaired')! : stored);
        expect(saved.layout.rows.map((row: { px: number }) => row.px)).toEqual([360, 840, 360]);
        expect(saved.sharedRows).toEqual({ details: { height: 840 } });
        expect(rowHeights()).toEqual([360, 600, 360]);

        view.unmount();
        vi.stubGlobal('innerHeight', 1000);
        mountWorkspace({ ...props, persistenceScope: measured ? 'repaired' : undefined });
        await ready();
        await waitFor(() => expect(rowHeights()).toEqual([360, 840, 360]));
        expect(screen.getByRole('tab', { name: '선택기' })).toHaveAttribute('aria-selected', 'true');
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('keeps saved height through tab activation and draws it on a taller reopen', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const preset = { ...COLUMN, layout: { ...COLUMN.layout, type: 'branch' as const, dir: 'column' as const,
        sizes: [50, 50], children: [group(['trend', 'selector']), group(['detail', 'kpi'])] } };
      const props = { presets: [preset], initialPreset: preset.id };
      saveStack([800, 360], { ...columnSpec, ...props });
      const view = mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([600, 360]));
      const tab = screen.getByRole('tab', { name: '선택기' });
      tab.focus();
      await userEvent.keyboard('{Enter}');
      fireEvent(window, new Event('pagehide'));
      expect(lastStored()).toMatchObject({ rows: [800, 360] });
      expect(rowHeights()).toEqual([600, 360]);

      view.unmount();
      vi.stubGlobal('innerHeight', 1000);
      mountWorkspace(props);
      await ready();
      await waitFor(() => expect(rowHeights()).toEqual([800, 360]));
      expect(screen.getByRole('tab', { name: '선택기' })).toHaveAttribute('aria-selected', 'true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('measures a restored stack after first displaying a fitted scope', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      saveStack([800, 360, 360], columnSpec, 'stack');
      const props = { ...ROWS_PROPS, persistenceScope: 'fit' };
      const view = mountWorkspace(props);
      await ready();
      expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
      expect(rowHeights()).toEqual([]);
      view.rerender(shell(<PanelWorkspace {...BASE} {...props} persistenceScope="stack" />));
      await waitFor(() => expect(rowHeights()).toEqual([600, 360, 360]));
      expect(written()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clamps the saved rows of each scope once on arrival, not only of the first (#3128)', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      saveStack([300, 360, 360], columnSpec, 'A');
      saveStack([800, 360, 360], columnSpec, 'B');
      const view = mountWorkspace({ ...ROWS_PROPS, persistenceScope: 'A' });
      await ready();
      await waitFor(() => { expect(rowHeights()).toEqual([300, 360, 360]); });
      view.rerender(shell(<PanelWorkspace {...BASE} {...ROWS_PROPS} persistenceScope="B" />));
      await waitFor(() => { expect(rowHeights()).toEqual([600, 360, 360]); });
      expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a stored stack mode with unusable rows measures them before showing (no fit was shown: the visible height less the toolbar is the baseline)', async () => {
    saveStack(['auto', 'auto', 'auto']);
    mountWorkspace(ROWS_PROPS);
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack');
    // Each automatic row is allocated the default height on restore.
    expect(rowHeights()).toEqual([360, 360, 360]);
  });

  it('caps a new preference at the visible height when a below panel joins or leaves after mount', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const primary = PANELS[0]!;
      const extra = { ...PANELS[1]!, placement: 'below' as const };
      const props = { presets: [{ id: 'single', label: BASE.label, layout: group([primary.id]) }], initialPreset: 'single' };
      saveStack([300], { ...columnSpec, ...props, panelIds: [primary.id] });
      const view = mountWorkspace({ ...props, panels: [primary] });
      await ready();
      expect(rowHeights()).toEqual([300]);

      view.rerender(shell(<PanelWorkspace {...BASE} {...props} panels={[{ ...primary, preferredHeight: 800 }, extra]} />));
      await waitFor(() => { expect(rowHeights()).toEqual([600, 360]); });

      rowSeparators()[0]!.focus();
      await userEvent.keyboard('{ArrowUp}');
      expect(rowHeights()).toEqual([576, 360]);
      view.rerender(shell(<PanelWorkspace {...BASE} {...props} panels={[{ ...primary, preferredHeight: 900 }]} />));
      await waitFor(() => { expect(rowHeights()).toEqual([600]); });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a shared row at its first-screen cap after hiding a member', async () => {
    vi.stubGlobal('innerHeight', 600);
    try {
      const panels = PANELS.map(panel => (['selector', 'detail'].includes(panel.id) ? { ...panel, placement: { row: 'shared' }, preferredHeight: 800 } : panel));
      saveStack([300, 320, 360], { ...columnSpec, sharedRows });
      mountWorkspace({ ...ROWS_PROPS, panels });
      await ready();
      await waitFor(() => { expect(rowHeights()).toEqual([300, 600, 360]); });
      await chooseFromMenu('상세 동작', '숨기기');
      expect(rowHeights()).toEqual([300, 600, 360]);
      await sleep(400);
      expect(lastStored()).toMatchObject({ rows: [300, 840, 360], sharedRowSizes: [{ id: 'shared', height: 840 }] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a manual shrink after saving and remounting under the same declaration', async () => {
    const panels = PANELS.map(panel => (panel.id === 'kpi' ? { ...panel, preferredHeight: 400 } : panel));
    saveStack([300, 400, 320]);
    const view = mountWorkspace({ ...ROWS_PROPS, panels });
    await ready();
    expect(rowHeights()).toEqual([300, 400, 440]);

    rowSeparators()[2]!.focus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    await sleep(400);
    expect(lastStored()).toMatchObject({ rows: [300, 400, 392], preferredSeen: { kpi: 400 } });
    view.unmount();
    mountWorkspace({ ...ROWS_PROPS, panels });
    await ready();
    expect(rowHeights()).toEqual([300, 400, 392]);
  });

  it('opens a row a returning standalone panel recreates at its declared height (#2820)', async () => {
    vi.stubGlobal('innerHeight', 900);
    const panels = [PANELS[0]!, { ...PANELS[2]!, placement: 'below' as const, preferredHeight: 360 }];
    saveStack([480], { ...columnSpec, panelIds: ['trend'] });
    const view = mountWorkspace({ ...ROWS_PROPS, panels });
    await ready();
    const opened = rowHeights();
    expect(opened).toEqual([480, 400]);
    view.rerender(shell(<PanelWorkspace {...BASE} {...ROWS_PROPS} panels={[PANELS[0]!]} />));
    await sleep(400);
    view.rerender(shell(<PanelWorkspace {...BASE} {...ROWS_PROPS} panels={panels} />));
    expect(await screen.findByRole('tab', { name: '상세' })).toBeInTheDocument();
    expect(rowHeights()).toEqual(opened);
  });

  it.each(['live', 'after remount'] as const)('keeps a shared row shrink when a declared member returns %s', async path => {
    vi.stubGlobal('innerHeight', 600);
    const panels = PANELS.filter(panel => panel.id !== 'kpi').map(panel => (
      panel.primary ? panel : { ...panel, placement: { row: 'shared' }, preferredHeight: 420 }
    ));
    const withoutDetail = panels.filter(panel => panel.id !== 'detail');
    const shared: PanelWorkspaceLayout = { type: 'branch', dir: 'row', sizes: [50, 50], children: [group(['selector']), group(['detail'])] };
    const layout: PanelWorkspaceLayout = { type: 'branch', dir: 'column', sizes: [40, 60], children: [group(['trend']), shared] };
    saveStack([300, 460], {
      ...columnSpec, panelIds: panels.map(panel => panel.id), sharedRows,
      presets: [{ id: COLUMN.id, layout }],
    });
    let view = mountWorkspace({ ...ROWS_PROPS, panels });
    await ready();
    expect(screen.getByRole('tab', { name: '상세' })).toBeInTheDocument();
    expect(rowHeights()).toEqual([300, 460]);

    rowSeparators()[1]!.focus();
    await userEvent.keyboard('{ArrowUp}');
    await sleep(400);
    const shrunk = { rows: [300, 436], sharedRowSizes: [{ id: 'shared', height: 436 }] };
    expect(lastStored()).toMatchObject({ ...shrunk, preferredSeen: { selector: 420, detail: 420 } });

    if (path === 'after remount') {
      view.unmount();
      view = mountWorkspace({ ...ROWS_PROPS, panels: withoutDetail });
      await ready();
    } else {
      view.rerender(shell(<PanelWorkspace {...BASE} {...ROWS_PROPS} panels={withoutDetail} />));
    }
    expect(screen.queryByRole('tab', { name: '상세' })).toBeNull();
    expect(rowHeights()).toEqual(shrunk.rows);
    await sleep(400);

    view.rerender(shell(<PanelWorkspace {...BASE} {...ROWS_PROPS} panels={panels} />));
    expect(await screen.findByRole('tab', { name: '상세' })).toBeInTheDocument();
    expect(rowHeights()).toEqual(shrunk.rows);
    await sleep(400);
    expect(lastStored()).toMatchObject({
      ...shrunk,
      preferredSeen: { selector: 420, detail: 420 },
      layout: { children: [{ panels: ['trend'] }, { children: [{ panels: ['selector'] }, { panels: ['detail'] }] }] },
    });
  });

  it.each([NaN, Infinity])('raises a shared row to the valid preference beside %s', async invalid => {
    vi.stubGlobal('innerHeight', 600);
    const panels = PANELS.map(panel => {
      if (panel.id === 'selector') return { ...panel, placement: { row: 'shared' }, preferredHeight: 480 };
      if (panel.id === 'detail') return { ...panel, placement: { row: 'shared' }, preferredHeight: invalid };
      return panel;
    });
    saveStack([300, 320, 360], { ...columnSpec, sharedRows });
    mountWorkspace({ ...ROWS_PROPS, panels });
    await ready();
    expect(rowHeights()).toEqual([300, 520, 360]);
  });

  it('a separator key resizes only the row above and the stored rows follow', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    rowSeparators()[0]!.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => { expect(rowHeights()).toEqual([324, 400, 500]); });
    await sleep(400);
    expect(lastStored().rows).toEqual([324, 400, 500]);
    expect(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-height')).toBe('1224px');
  });

  it('기본 배치 derives the rows from the preset and the fit height, so repeating it never adds height', async () => {
    saveStack([300, 400, 900]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => { expect(rowHeights()).toEqual([360, 360, 360]); });
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await settle();
    expect(rowHeights()).toEqual([360, 360, 360]);
  });

  it('a preset in stack mode re-enters the rows from the new shares and the height fit mode gave', async () => {
    mountWorkspace(ROWS_PROPS);
    await ready();
    await choose('아래로 쌓기');
    await choose('집중');
    // One row with nothing declared fills jsdom's 768px window without reserving the drop strip.
    await waitFor(() => { expect(rowHeights()).toEqual([768]); });
    await choose('세로');
    await waitFor(() => { expect(rowHeights()).toEqual([360, 360, 360]); });
  });

  it('아래 새 줄로 옮기기 adds a 360 row, keeps the others, and is absent for a panel alone in the last row', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '선택기 동작' })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: '아래 새 줄로 옮기기' }));
    await waitFor(() => { expect(rowHeights()).toEqual([300, 400, 500, 360]); });
    expect(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-height')).toBe('1560px');
    await userEvent.click(screen.getAllByRole('button', { name: '선택기 동작' })[0]!);
    expect(screen.queryByRole('menuitem', { name: '아래 새 줄로 옮기기' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    // A panel in an earlier row still can move below.
    await userEvent.click(screen.getAllByRole('button', { name: '추세 동작' })[0]!);
    expect(await screen.findByRole('menuitem', { name: '아래 새 줄로 옮기기' })).toBeInTheDocument();
  });

  it('moves a panel to a new bottom row using the keyboard while the strip is absent', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    screen.getAllByRole('button', { name: '선택기 동작' })[0]!.focus();
    await userEvent.keyboard('{Enter}');
    const move = await screen.findByRole('menuitem', { name: '아래 새 줄로 옮기기' });
    move.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => { expect(rowHeights()).toEqual([300, 400, 500, 360]); });
    expect(screen.queryByText('여기에 놓으면 아래에 새 줄')).not.toBeInTheDocument();
  });

  it('shows a sticky strip during a tab drag and creates a new bottom row on drop', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    const engine = document.querySelector<HTMLElement>('[data-dock-rows]')!;
    const boxHeight = engine.style.getPropertyValue('--dock-rows-box');
    const tab = screen.getByRole('tab', { name: '선택기' });
    try {
      fireEvent.dragStart(tab);
      const strip = screen.getByText('여기에 놓으면 아래에 새 줄');
      expect(engine.nextElementSibling).toBe(strip);
      expect(engine.style.getPropertyValue('--dock-rows-box')).toBe(boxHeight);
      expect(strip).toHaveClass('sticky', 'bottom-0', 'z-20');
      fireEvent.dragOver(strip);
      expect(strip).toHaveAttribute('data-dock-drop-accepted');
      fireEvent.drop(strip);
      await waitFor(() => { expect(rowHeights()).toEqual([300, 400, 500, 360]); });
      expect(strip).not.toBeInTheDocument();
    } finally {
      fireEvent.dragEnd(tab);
    }
  });

  describe('the engine\'s own drag carries the moved panel (the layout alone cannot say which panel moved)', () => {
    const engineDrop = (panelId: string, position: 'top' | 'center', onto: string) => {
      const props = dockProps.current!;
      act(() => {
        props.onEdit({ kind: 'drop', panels: [panelId], whole: false, target: { panelId: onto, position } });
      });
    };

    it('a tab dragged above the first row is a new first row of 360; the other rows keep their px', async () => {
      saveStack([300, 400, 500]);
      mountWorkspace(ROWS_PROPS);
      await ready();
      engineDrop('kpi', 'top', 'trend');
      await waitFor(() => { expect(rowHeights()).toEqual([360, 300, 400]); });
    });

    it('a tab dragged out of a shared row to the top: 360 above, the row it left keeps its px', async () => {
      saveStack([300, 400, 500]);
      mountWorkspace(ROWS_PROPS);
      await ready();
      engineDrop('selector', 'top', 'trend');
      await waitFor(() => { expect(rowHeights()).toEqual([360, 300, 400, 500]); });
    });

    it('a drop into the tabs of another row makes no row: the emptied row goes and the others keep their px', async () => {
      saveStack([300, 400, 500]);
      mountWorkspace(ROWS_PROPS);
      await ready();
      engineDrop('kpi', 'center', 'trend');
      await waitFor(() => { expect(rowHeights()).toEqual([300, 400]); });
    });

    it('is used once: a later layout report without a drop of its own carries no moved panel', async () => {
      saveStack([300, 400, 500]);
      mountWorkspace(ROWS_PROPS);
      await ready();
      engineDrop('kpi', 'center', 'trend');
      await waitFor(() => { expect(rowHeights()).toEqual([300, 400]); });
      // No drop was reported for this one: with a stale `kpi` it would be the new 360 row at the top; without, the earlier row keeps the shared 300.
      const props = dockProps.current!;
      act(() => { props.onEdit({ kind: 'structure', root: decodeV1Tree(movePanel(props.layout as Parameters<typeof movePanel>[0], 'kpi', { panelId: 'trend', position: 'top' }))! }); });
      await waitFor(() => { expect(rowHeights()).toEqual([300, 360, 400]); });
    });
  });

  it('is not offered in fit mode', async () => {
    mountWorkspace(ROWS_PROPS);
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '선택기 동작' })[0]!);
    await screen.findByRole('menuitem', { name: '숨기기' });
    expect(screen.queryByRole('menuitem', { name: '아래 새 줄로 옮기기' })).toBeNull();
  });

  it('hiding the only panel of a row removes the row and shrinks the workspace; the other rows keep their px', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    await chooseFromMenu('지표 동작', '숨기기');
    await waitFor(() => { expect(rowHeights()).toEqual([300, 400]); });
    expect(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-height')).toBe('700px');
  });

  it('narrow: stack is inactive and the mode radios are off with the reason; the stored mode and rows survive and return on widening', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace(ROWS_PROPS);
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit'); });
    expect(document.querySelector('[data-dock-rows]')).toBeNull();
    for (const name of ['화면 맞춤', '아래로 쌓기']) expect(await modeItem(name)).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(within(screen.getByRole('menu')).getByRole('group').getAttribute('aria-describedby')!)).toHaveTextContent('좁은 폭에서는 화면 맞춤으로 보입니다');
    await sleep(400);
    expect(written()).toEqual([]);
    observer.resize(1200);
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack'); });
    expect(rowHeights()).toEqual([300, 400, 500]);
  });

  it('a compact preset edited while narrow never replaces the stored mode and rows', async () => {
    saveStack([300, 400, 500]);
    mountWorkspace({ ...ROWS_PROPS, compactPreset: 'stack' });
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit'); });
    await chooseFromMenu('상세 동작', '숨기기');
    expect(screen.queryByRole('tab', { name: '상세' })).toBeNull();
    await sleep(400);
    expect(written()).toEqual([]);
    observer.resize(1200);
    await waitFor(() => { expect(rowHeights()).toEqual([300, 400, 500]); });
  });

  it('tells the page it is in flow only while stack shows', async () => {
    const register = vi.fn();
    const unregister = vi.fn();
    register.mockImplementation(() => unregister);
    saveStack([300, 400, 500]);
    const view = render(shell(<PageFlowContext.Provider value={register}><PanelWorkspace {...BASE} {...ROWS_PROPS} /></PageFlowContext.Provider>));
    await ready();
    expect(register).toHaveBeenCalledTimes(1);
    await choose('화면 맞춤');
    expect(unregister).toHaveBeenCalledTimes(1);
    await choose('아래로 쌓기');
    expect(register).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(unregister).toHaveBeenCalledTimes(2);
  });
});

describe('PanelWorkspace: initialMode (#690)', () => {
  const COLUMN: PanelWorkspaceProps['presets'][number] = {
    id: 'column', label: { ko: '세로', en: 'Column' },
    layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend']), { type: 'branch', dir: 'row', sizes: [1, 1], children: [group(['selector']), group(['detail'])] }, group(['kpi'])] },
  };
  const PROPS: Partial<PanelWorkspaceProps> = { presets: [COLUMN, ...PRESETS], initialPreset: 'column' };
  const workspace = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;

  it('an untouched workspace starts in 아래로 쌓기 with its rows measured', async () => {
    mountWorkspace({ ...PROPS, initialMode: 'stack' });
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack');
    expect(await modeItem('아래로 쌓기')).toBeChecked();
    expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(3);
  });

  it('without initialMode, or with initialMode fit, it starts fitted as before', async () => {
    mountWorkspace(PROPS);
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
    cleanup();
    mountWorkspace({ ...PROPS, initialMode: 'fit' });
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
  });

  it('a saved fit wins over initialMode', async () => {
    save({ mode: 'fit' }, { spec: { ...baseSpec, ...PROPS } });
    mountWorkspace({ ...PROPS, initialMode: 'stack' });
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
    expect(await modeItem('화면 맞춤')).toBeChecked();
  });

  it('narrow: fit shows, the stored mode is untouched, and stack returns on widening; 기본 배치 keeps the mode', async () => {
    mountWorkspace({ ...PROPS, initialMode: 'stack' });
    await ready();
    observer.resize(600);
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit'); });
    expect(document.querySelector('[data-dock-rows]')).toBeNull();
    await sleep(400);
    expect(written()).toEqual([]); // O-1 owner decision
    observer.resize(1200);
    await waitFor(() => { expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack'); });
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await settle();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack');
    await choose('화면 맞춤');
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await settle();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
  });
});

describe('PanelWorkspace: revealRequest (#690)', () => {
  const tab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`)!;
  const FOCUS_PROPS: Partial<PanelWorkspaceProps> = { initialPreset: 'focus' };
  /** Re-renders the same tree with a new request: the workspace stays mounted. */
  const withRequest = (request: PanelWorkspaceProps['revealRequest'], extra: Partial<PanelWorkspaceProps> = {}) => shell(<PanelWorkspace {...BASE} {...FOCUS_PROPS} {...extra} revealRequest={request} />);

  it('makes the panel the active tab of its group without remounting any panel or reading again', async () => {
    const view = render(withRequest(null));
    await ready();
    const queries = menuQuery.mock.calls.length;
    expect(tab('selector')).toHaveAttribute('aria-selected', 'true');
    view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
    await waitFor(() => { expect(tab('kpi')).toHaveAttribute('aria-selected', 'true'); });
    expect(tab('selector')).toHaveAttribute('aria-selected', 'false');
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    expect(menuQuery.mock.calls.length).toBe(queries);
    await sleep(400);
    expect(JSON.stringify(storedValue(written().at(-1)!).layout)).toContain('"active":"kpi"'); // O-1 owner decision
  });

  it('does nothing for the same seq, null, an unknown panel (development diagnostic) and a request present on mount', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(withRequest({ panelId: 'kpi', seq: 1 }));
    await ready();
    expect(tab('selector')).toHaveAttribute('aria-selected', 'true');
    view.rerender(withRequest({ panelId: 'kpi', seq: 2 }));
    await waitFor(() => { expect(tab('kpi')).toHaveAttribute('aria-selected', 'true'); });
    await userEvent.click(tab('detail'));
    await settle();
    view.rerender(withRequest({ panelId: 'kpi', seq: 2 }));
    view.rerender(withRequest(null));
    await settle();
    expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
    view.rerender(withRequest({ panelId: 'nope', seq: 3 }));
    await settle();
    expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
    expect(error.mock.calls.some(([message]) => String(message).includes('"nope"'))).toBe(true);
    error.mockRestore();
  });

  it('applies a request present on mount only while its sender waits for an answer, and answers once', async () => {
    const onHandled = vi.fn<() => void>();
    const first = render(withRequest({ panelId: 'kpi', seq: 1, onHandled }));
    await waitFor(() => { expect(tab('kpi')).toHaveAttribute('aria-selected', 'true'); });
    expect(onHandled).toHaveBeenCalledTimes(1);
    first.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
    await userEvent.click(tab('detail'));
    await settle();
    first.unmount();
    render(withRequest({ panelId: 'kpi', seq: 1 }));
    await ready();
    await settle();
    expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
    expect(onHandled).toHaveBeenCalledTimes(1);
  });

  it('a hidden panel stays hidden', async () => {
    const view = render(withRequest(null));
    await ready();
    await chooseFromMenu('선택기 동작', '숨기기');
    await waitFor(() => { expect(document.querySelector('[role="tab"][data-tab-panel-id="selector"]')).toBeNull(); });
    view.rerender(withRequest({ panelId: 'selector', seq: 1 }));
    await settle();
    expect(document.querySelector('[role="tab"][data-tab-panel-id="selector"]')).toBeNull();
    expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
  });

  it.each(['stacked', 'maximized'])('restores a hidden panel to its declared row on an explicit reveal from a %s workspace', async mode => {
    const extra: Partial<PanelWorkspaceProps> = {
      panels: [PANELS[0]!, { ...PANELS[1]!, placement: 'below' }],
      presets: [{ id: 'focus', label: { ko: '집중', en: 'Focus' }, layout: group(['trend']) }],
      initialMode: 'stack', compactBelow: 0,
    };
    const view = render(withRequest(null, extra));
    await ready();
    await chooseFromMenu('선택기 동작', '숨기기');
    await waitFor(() => expect(tab('selector')).toBeNull());
    if (mode === 'maximized') await userEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
    view.rerender(withRequest({ panelId: 'selector', seq: 1, restoreHidden: true }, extra));
    await waitFor(() => expect(tab('selector')).toHaveAttribute('aria-selected', 'true'));
    expect(document.querySelector('[data-dock-panel="selector"]')).toHaveAttribute('data-dock-visible', 'true');
    expect(document.querySelector('[data-dock-row-separator="1"]')).toBeInTheDocument();
    expect(tab('trend').compareDocumentPosition(tab('selector')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each(['same', 'other'] as const)('activates a newly added panel in the %s group during maximize', async target => {
    const panels = [PANELS[0]!, PANELS[1]!];
    const detail = { ...PANELS[2]!, placement: target === 'other' ? 'below' as const : undefined };
    const extra = { panels, initialMode: 'stack' as const, compactBelow: 0 };
    const view = render(withRequest(null, extra));
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    view.rerender(withRequest({ panelId: 'detail', seq: 1 }, { ...extra, panels: [...panels, detail] }));
    await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
    expect(document.querySelector('[data-dock-panel="detail"]')).toHaveAttribute('data-dock-visible', 'true');
    expect(screen.queryAllByRole('button', { name: '원래 크기로' })).toHaveLength(target === 'same' ? 1 : 0);
  });

  it('while another panel is maximized it is a no-op: the maximize is kept and the request is not queued', async () => {
    const view = render(withRequest(null));
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '추세 최대화' })[0]!);
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="selector"]')).toHaveAttribute('data-dock-visible', 'false'); });
    view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
    await settle();
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    await settle();
    expect(tab('selector')).toHaveAttribute('aria-selected', 'true');
    expect(tab('kpi')).toHaveAttribute('aria-selected', 'false');
  });

  it('never moves focus', async () => {
    const view = render(withRequest(null));
    await ready();
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
    await waitFor(() => { expect(tab('kpi')).toHaveAttribute('aria-selected', 'true'); });
    await settle();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it.each(['newer reveal', 'invalid target', 'population', 'pointer', 'focus'] as const)(
    'cancels pending reveal focus on %s before the old tab draws', async cause => {
      const outside = document.createElement('button');
      document.body.append(outside);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const request = { panelId: 'kpi', seq: 1, focus: true };
      const view = render(withRequest(null));
      await ready();
      // Withhold the tab from the focus lookup until after the action that cancels its retry.
      const dock = tab('kpi').closest('[data-dock-layout]')!;
      const query = dock.querySelectorAll.bind(dock);
      const delayedTab = vi.spyOn(dock, 'querySelectorAll').mockImplementation(selector =>
        query(selector === '[role="tab"][data-tab-panel-id]' ? `${selector}:not([data-tab-panel-id="kpi"])` : selector));
      try {
        view.rerender(withRequest(request));
        await settle();
        expect(tab('kpi')).not.toHaveFocus();
        if (cause === 'newer reveal') view.rerender(withRequest({ panelId: 'trend', seq: 2 }));
        if (cause === 'invalid target') view.rerender(withRequest({ panelId: 'missing', seq: 2 }));
        if (cause === 'population') view.rerender(withRequest(null));
        if (cause === 'pointer') fireEvent.pointerDown(outside);
        if (cause === 'focus') outside.focus();
        delayedTab.mockRestore();
        await sleep(310);
        expect(tab('kpi')).not.toHaveFocus();
      } finally {
        delayedTab.mockRestore();
        error.mockRestore();
        outside.remove();
      }
    },
  );

  describe('row focus and maximize exit', () => {
    const extra: Partial<PanelWorkspaceProps> = {
      panels: [{ ...PANELS[0]!, preferredHeight: 320 }, { ...PANELS[1]!, placement: 'below', preferredHeight: 320 }],
      presets: [{ id: 'focus', label: { ko: '집중', en: 'Focus' }, layout: { type: 'branch', dir: 'column', sizes: [1, 1],
        children: [group(['trend']), group(['selector'])] } }],
      initialMode: 'stack', compactBelow: 0,
    };
    beforeEach(() => {
      save({ mode: 'stack', rows: [360, 360] }, {
        spec: { panelIds: ['trend', 'selector'], primaryId: 'trend', presets: extra.presets!, initialPreset: 'focus', initialMode: 'stack' },
      });
    });
    const content = (request: PanelWorkspaceProps['revealRequest']) => (
      shell(<div data-test-scrollport style={{ overflowY: 'auto' }} ref={element => {
        if (element) Object.defineProperty(element, 'clientHeight', { configurable: true, value: 900 });
      }}>
        <PanelWorkspace {...BASE} {...FOCUS_PROPS} {...extra} revealRequest={request} />
      </div>)
    );

    function scrollHarness() {
      const scrollport = document.querySelector<HTMLElement>('[data-test-scrollport]')!;
      expect(document.querySelector('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
      const scrollTo = vi.fn(({ top }: ScrollToOptions) => { scrollport.scrollTop = top!; });
      Object.defineProperty(scrollport, 'scrollTo', { configurable: true, value: scrollTo });
      const measure = HTMLElement.prototype.getBoundingClientRect;
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
      rect.mockImplementation(function (this: HTMLElement) {
        if (this === scrollport) return new DOMRect(0, 0, 1200, 600);
        if (this.hasAttribute('data-panel-workspace')) return new DOMRect(0, -scrollport.scrollTop, 1200, 600);
        if (this.matches('.dv-groupview') && this.contains(tab('selector'))) return new DOMRect(0, 460 - scrollport.scrollTop, 1200, 300);
        return measure.call(this);
      });
      return { scrollport, scrollTo, restore: () => {
        scrollport.dispatchEvent(new Event('scrollend'));
        Reflect.deleteProperty(scrollport, 'scrollTo');
        rect.mockRestore();
      } };
    }

    it.each([['on', 'smooth'], ['reduce', 'auto']] as const)('leaves the focused row as the final scroll destination with motion %s', async (motion, behavior) => {
      const view = render(content(null));
      await ready();
      const scroll = scrollHarness();
      const motionBefore = document.documentElement.getAttribute('data-motion');
      try {
        applyMotionPreference(motion);
        scroll.scrollport.scrollTop = 40;
        fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
        scroll.scrollport.scrollTop = 0; // Mimic the browser clamping the scrollport around the short maximized layout.
        view.rerender(content({ panelId: 'selector', seq: 1, exitMaximize: true, focus: true }));
        await sleep(250);
        expect(tab('selector')).toHaveFocus();
        expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior });
        expect(scroll.scrollport.scrollTop).toBe(460);
      } finally {
        scroll.restore();
        if (motionBefore === null) document.documentElement.removeAttribute('data-motion');
        else document.documentElement.setAttribute('data-motion', motionBefore);
      }
    });

    it('restores the saved offset on an ordinary maximize dismissal', async () => {
      render(content(null));
      await ready();
      const scroll = scrollHarness();
      try {
        scroll.scrollport.scrollTop = 40;
        fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
        scroll.scrollport.scrollTop = 0; // Mimic the browser clamping the scrollport around the short maximized layout.
        fireEvent.keyDown(tab('trend'), { key: 'Escape' });
        await sleep(250);
        expect(scroll.scrollport.scrollTop).toBe(40);
        expect(scroll.scrollTo).not.toHaveBeenCalled();
      } finally { scroll.restore(); }
    });

    it('drops the saved offset and aligns the reopened row when hosted show ends another panel maximize', async () => {
      let commands: readonly WorkspaceCommand[] = [];
      function Reader() { commands = useWorkspaceCommands(); return null; }
      render(shell(<WorkspaceCommandsHost><Reader /><div data-test-scrollport style={{ overflowY: 'auto' }} ref={element => {
        if (element) Object.defineProperty(element, 'clientHeight', { configurable: true, value: 900 });
      }}>
        <PanelWorkspace {...BASE} {...FOCUS_PROPS} {...extra} revealRequest={null} />
      </div></WorkspaceCommandsHost>));
      await ready();
      await chooseFromMenu('선택기 동작', '숨기기');
      await waitFor(() => expect(tab('selector')).toBeNull());
      await waitFor(() => expect(commands.some(command => command.id === 'show:selector')).toBe(true));
      const scroll = scrollHarness();
      let top = 0;
      const writes: number[] = [];
      Object.defineProperty(scroll.scrollport, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (value: number) => { top = value; writes.push(value); },
      });
      try {
        scroll.scrollport.scrollTop = 40;
        fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
        expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
        scroll.scrollport.scrollTop = 0; // Mimic the browser clamping the scrollport around the short maximized layout.
        writes.length = 0;
        const showCommand = commands.find(command => command.id === 'show:selector')!;
        expect(showCommand.afterClose).toBeTypeOf('function');
        act(() => { showCommand.run(); });
        act(() => { showCommand.afterClose?.(); });
        await sleep(250);
        expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
        expect(tab('selector')).toHaveAttribute('aria-selected', 'true');
        expect(tab('selector')).toHaveFocus();
        expect(writes).not.toContain(40);
        expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        expect(scroll.scrollport.scrollTop).toBe(460);
      } finally { scroll.restore(); }
    });

    it('drops the saved offset on standalone Hidden Panels maximize exit without writing it back', async () => {
      render(content(null));
      await ready();
      await chooseFromMenu('선택기 동작', '숨기기');
      await waitFor(() => expect(tab('selector')).toBeNull());
      const scroll = scrollHarness();
      let top = 0;
      const writes: number[] = [];
      Object.defineProperty(scroll.scrollport, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (value: number) => { top = value; writes.push(value); },
      });
      try {
        scroll.scrollport.scrollTop = 40;
        fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
        scroll.scrollport.scrollTop = 0; // Mimic the browser clamping the scrollport around the short maximized layout.
        writes.length = 0;
        await chooseFromMenu('숨긴 패널 1', '선택기 다시 보기');
        await sleep(250);
        expect(tab('selector')).toHaveFocus();
        expect(writes).not.toContain(40);
        expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        expect(scroll.scrollport.scrollTop).toBe(460);
      } finally { scroll.restore(); }
    });

    it('reopens a hidden lower row with the same scroll and focus as explicit opening', async () => {
      render(content(null));
      await ready();
      await chooseFromMenu('선택기 동작', '숨기기');
      const scroll = scrollHarness();
      try {
        await chooseFromMenu('숨긴 패널 1', '선택기 다시 보기');
        await sleep(250);
        expect(tab('selector')).toHaveFocus();
        expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
      } finally { scroll.restore(); }
    });
  });

  describe('show + activate + focus matrix across L2, L4, L5, L6 (C6, S2, S3)', () => {
    type MatrixPlacement = 'row' | 'below' | 'none';
    type LayoutCase = {
      id: 'L2' | 'L4' | 'L5' | 'L6-target' | 'L6-other';
      mode: 'fit' | 'stack';
      sharedGroup: boolean;
      active: 'selector' | 'detail';
    };
    const cases: readonly LayoutCase[] = [
      { id: 'L2', mode: 'stack', sharedGroup: false, active: 'detail' },
      { id: 'L4', mode: 'fit', sharedGroup: true, active: 'detail' },
      { id: 'L5', mode: 'fit', sharedGroup: true, active: 'selector' },
      { id: 'L6-target', mode: 'stack', sharedGroup: true, active: 'detail' },
      { id: 'L6-other', mode: 'stack', sharedGroup: true, active: 'selector' },
    ];
    const presets: PanelWorkspaceProps['presets'] = [{
      id: 'matrix', label: { ko: '행렬', en: 'Matrix' },
      layout: { type: 'branch', dir: 'column', sizes: [1, 1], children: [group(['trend']), group(['selector'])] },
    }];
    const makePanels = (placement: MatrixPlacement): PanelWorkspaceProps['panels'] => [
      { ...PANELS[0]!, preferredHeight: 320 },
      { ...PANELS[1]!, preferredHeight: 320 },
      {
        ...PANELS[2]!,
        preferredHeight: 320,
        ...(placement === 'row' ? { placement: { row: 'table-pair' } } : placement === 'below' ? { placement: 'below' as const } : {}),
      },
    ];
    const seedCase = (layoutCase: LayoutCase, placement: MatrixPlacement) => {
      const top = group(['trend']);
      const second = layoutCase.sharedGroup ? group(['selector', 'detail'], layoutCase.active) : group(['selector']);
      const layout: PanelWorkspaceLayout = layoutCase.sharedGroup
        ? { type: 'branch', dir: 'column', sizes: [50, 50], children: [top, second] }
        : { type: 'branch', dir: 'column', sizes: [34, 33, 33], children: [top, second, group(['detail'])] };
      save({
        preset: 'matrix',
        mode: layoutCase.mode,
        layout,
        rows: layoutCase.mode === 'stack' ? (layoutCase.sharedGroup ? [360, 360] : [360, 360, 360]) : undefined,
      }, {
        spec: {
          panelIds: ['trend', 'selector', 'detail'],
          primaryId: 'trend',
          presets,
          initialPreset: 'matrix',
          initialMode: layoutCase.mode,
          ...(placement === 'row' ? { sharedRows: [{ id: 'table-pair', panels: ['detail'] }] } : placement === 'below' ? { below: ['detail'] } : {}),
        },
      });
    };
    const renderMatrix = (layoutCase: LayoutCase, placement: MatrixPlacement, request: PanelWorkspaceProps['revealRequest'] = null) => (
      shell(<div data-test-scrollport style={{ overflowY: 'auto' }} ref={element => {
        if (element) Object.defineProperty(element, 'clientHeight', { configurable: true, value: 900 });
      }}>
        <PanelWorkspace {...BASE} {...FOCUS_PROPS} panels={makePanels(placement)} presets={presets} initialPreset="matrix"
          initialMode={layoutCase.mode} compactBelow={0} revealRequest={request} />
      </div>)
    );
    const matrixScrollHarness = (targetId: string, { holdSmooth = false, otherRow }: {
      holdSmooth?: boolean;
      otherRow?: { id: string; top: number };
    } = {}) => {
      const scrollport = document.querySelector<HTMLElement>('[data-test-scrollport]')!;
      const scrollTo = vi.fn(({ top, behavior }: ScrollToOptions) => {
        if (top !== undefined && !(holdSmooth && behavior === 'smooth')) scrollport.scrollTop = top;
      });
      Object.defineProperty(scrollport, 'scrollTo', { configurable: true, value: scrollTo });
      const measure = HTMLElement.prototype.getBoundingClientRect;
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
      rect.mockImplementation(function (this: HTMLElement) {
        if (this === scrollport) return new DOMRect(0, 0, 1200, 600);
        if (this.hasAttribute('data-panel-workspace')) return new DOMRect(0, -scrollport.scrollTop, 1200, 600);
        if (this.matches('.dv-groupview') && document.querySelector(`[data-tab-panel-id="${targetId}"]`) && this.contains(document.querySelector(`[data-tab-panel-id="${targetId}"]`))) {
          return new DOMRect(0, 460 - scrollport.scrollTop, 1200, 300);
        }
        if (otherRow && this.matches('.dv-groupview') && this.querySelector(`[data-tab-panel-id="${otherRow.id}"]`)) {
          return new DOMRect(0, otherRow.top - scrollport.scrollTop, 1200, 300);
        }
        return measure.call(this);
      });
      return { scrollport, scrollTo, restore: () => {
        scrollport.dispatchEvent(new Event('scrollend'));
        Reflect.deleteProperty(scrollport, 'scrollTo');
        rect.mockRestore();
      } };
    };

    it.each(cases)('Load ($id): moves neither focus nor scroll on initial render', async layoutCase => {
      seedCase(layoutCase, 'row');
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();
      render(renderMatrix(layoutCase, 'row'));
      await ready();
      const scroll = matrixScrollHarness('detail');
      try {
        await sleep(250);
        expect(document.activeElement).toBe(outside);
        expect(scroll.scrollTo).not.toHaveBeenCalled();
        expect(tab('detail')).toHaveAttribute('aria-selected', layoutCase.active === 'detail' ? 'true' : 'false');
      } finally {
        scroll.restore();
        outside.remove();
      }
    });

    it.each(cases)('Open via revealRequest ($id): selects, focuses and applies layout-aware scroll', async layoutCase => {
      seedCase(layoutCase, 'row');
      const view = render(renderMatrix(layoutCase, 'row'));
      await ready();
      const scroll = matrixScrollHarness('detail');
      try {
        view.rerender(renderMatrix(layoutCase, 'row', { panelId: 'detail', seq: 1, focus: true }));
        await sleep(250);
        expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
        expect(tab('detail')).toHaveFocus();
        if (layoutCase.mode === 'stack') {
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        } else {
          expect(scroll.scrollTo).not.toHaveBeenCalled();
        }
      } finally { scroll.restore(); }
    });

    describe('motion preference during a focused reveal', () => {
      const root = document.documentElement;
      let previousMotion: string | null;
      beforeEach(() => { previousMotion = root.getAttribute('data-motion'); });
      afterEach(() => {
        if (previousMotion === null) root.removeAttribute('data-motion');
        else root.setAttribute('data-motion', previousMotion);
      });

      const openFocused = async (layoutCase: LayoutCase) => {
        seedCase(layoutCase, 'row');
        const view = render(renderMatrix(layoutCase, 'row'));
        await ready();
        const scroll = matrixScrollHarness('detail', { holdSmooth: true });
        return { ...scroll, reveal: () => {
          view.rerender(renderMatrix(layoutCase, 'row', { panelId: 'detail', seq: 1, focus: true }));
          return waitFor(() => expect(tab('detail')).toHaveFocus());
        } };
      };

      it('finishes an in-flight stacked reveal immediately at the original destination when Reduce is chosen', async () => {
        applyMotionPreference('on');
        const scroll = await openFocused(cases[0]!);
        try {
          await scroll.reveal();
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          expect(scroll.scrollport.scrollTop).toBe(0);
          scroll.scrollport.scrollTop = 150; // Partway through the browser's smooth scroll.
          act(() => applyMotionPreference('reduce'));
          expect(scroll.scrollTo).toHaveBeenCalledTimes(2);
          expect(scroll.scrollTo).toHaveBeenLastCalledWith({ top: 460, behavior: 'auto' });
          expect(scroll.scrollport.scrollTop).toBe(460);
          expect(tab('detail')).toHaveFocus();
        } finally { scroll.restore(); }
      });

      it('reveals immediately in stack mode when Reduce is already selected', async () => {
        applyMotionPreference('reduce');
        const scroll = await openFocused(cases[0]!);
        try {
          await scroll.reveal();
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'auto' });
          expect(scroll.scrollport.scrollTop).toBe(460);
        } finally { scroll.restore(); }
      });

      it('does not replay an in-flight stacked reveal after maximizing a different panel', async () => {
        applyMotionPreference('on');
        const scroll = await openFocused(cases[0]!);
        try {
          await scroll.reveal();
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          scroll.scrollport.scrollTop = 150;

          fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
          expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
          expect(scroll.scrollport.scrollTop).toBe(0);

          // Reduce can arrive before the browser reports completion of the superseded scroll.
          act(() => applyMotionPreference('reduce'));
          expect(scroll.scrollport.scrollTop).toBe(0);
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        } finally { scroll.restore(); }
      });

      it('keeps a newer focused reveal after an earlier move-below alignment retries', async () => {
        applyMotionPreference('reduce');
        const layoutCase = cases[0]!;
        seedCase(layoutCase, 'row');
        const view = render(renderMatrix(layoutCase, 'row'));
        await ready();
        const scroll = matrixScrollHarness('detail', { otherRow: { id: 'trend', top: 820 } });
        try {
          await chooseFromMenu('추세 동작', '아래 새 줄로 옮기기');
          await waitFor(() => expect(scroll.scrollport.scrollTop).toBe(820));
          view.rerender(renderMatrix(layoutCase, 'row', { panelId: 'detail', seq: 1, focus: true }));
          await waitFor(() => expect(tab('detail')).toHaveFocus());
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'auto' });

          await sleep(350); // Past the final 300 ms move-below alignment.
          expect(scroll.scrollport.scrollTop).toBe(460);
          expect(tab('detail')).toHaveFocus();
        } finally { scroll.restore(); }
      });

      it('keeps Shift+Tab focus visible after a move-below alignment', async () => {
        const layoutCase = cases[0]!;
        seedCase(layoutCase, 'row');
        render(renderMatrix(layoutCase, 'row'));
        await ready();
        const scroll = matrixScrollHarness('detail', { otherRow: { id: 'trend', top: 820 } });
        const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
        const measure = rect.getMockImplementation()!;
        rect.mockImplementation(function (this: HTMLElement) {
          const row = tab('detail')?.closest('.dv-groupview');
          if ((row && this !== row && row.contains(this)) || this.closest('[data-dock-panel=detail]')) {
            return new DOMRect(0, 460 - scroll.scrollport.scrollTop, 120, 24);
          }
          return measure.call(this);
        });
        try {
          await chooseFromMenu('추세 동작', '아래 새 줄로 옮기기');
          await waitFor(() => expect(tab('trend') === document.activeElement).toBe(true));
          expect(scroll.scrollport.scrollTop).toBe(820);
          expect(fireEvent.keyDown(tab('trend'), { key: 'Tab', shiftKey: true })).toBe(false);
          const focused = document.activeElement;
          expect({
            inDetail: tab('detail').closest('.dv-groupview')?.contains(focused) || !!focused?.closest('[data-dock-panel=detail]'),
            panel: focused?.closest('[data-dock-panel]')?.getAttribute('data-dock-panel'),
          }).toMatchObject({ inDetail: true });
          expect(scroll.scrollport.scrollTop).toBe(460);
          await sleep(350);
          expect(scroll.scrollport.scrollTop).toBe(460);
          expect(document.activeElement === focused).toBe(true);
        } finally {
          scroll.restore();
        }
      });

      it('runs delayed alignment after the placed tab receives menu focus back', async () => {
        const layoutCase = cases[0]!;
        seedCase(layoutCase, 'row');
        render(renderMatrix(layoutCase, 'row'));
        await ready();
        const row = { id: 'trend', top: 820 };
        const scroll = matrixScrollHarness('detail', { otherRow: row });
        try {
          await chooseFromMenu('추세 동작', '아래 새 줄로 옮기기');
          await waitFor(() => expect(tab('trend')).toHaveFocus());
          expect(scroll.scrollport.scrollTop).toBe(820);
          row.top = 940; // Dockview finishes sizing the placed row after focus has returned.
          await sleep(350);
          expect(scroll.scrollport.scrollTop).toBe(940);
          expect(tab('trend')).toHaveFocus();
        } finally { scroll.restore(); }
      });

      it('aligns only the latest of two drop placements queued in one turn', async () => {
        const layoutCase = cases[0]!;
        seedCase(layoutCase, 'row');
        render(renderMatrix(layoutCase, 'row'));
        await ready();
        const scroll = matrixScrollHarness('detail', { otherRow: { id: 'trend', top: 820 } });
        const write = vi.spyOn(scroll.scrollport, 'scrollTop', 'set');
        try {
          act(() => {
            dockProps.current!.onEdit({ kind: 'drop', panels: ['trend'], whole: false, target: { below: 3 } });
            dockProps.current!.onEdit({ kind: 'drop', panels: ['detail'], whole: false, target: { below: 3 } });
          });
          await sleep(350);
          expect(scroll.scrollport.scrollTop).toBe(460);
          expect(write).not.toHaveBeenCalledWith(820);
        } finally {
          write.mockRestore();
          scroll.restore();
        }
      });

      it('makes a panel dropped on the bottom band the last row when the row it leaves becomes two rows (#4700)', async () => {
        const split: PanelWorkspaceProps['presets'][number] = {
          id: 'split', label: { ko: '나눔', en: 'Split' },
          layout: { type: 'branch', dir: 'row', sizes: [1, 1], children: [group(['selector']), { type: 'branch', dir: 'column', sizes: [1, 1], children: [group(['trend']), group(['detail'])] }] },
        };
        mountWorkspace({ panels: makePanels('none'), presets: [split], initialPreset: 'split', initialMode: 'stack' });
        await ready();
        expect(dockProps.current!.layout).toMatchObject({ dir: 'row', children: [{ panels: ['selector'] }, { dir: 'column' }] });
        act(() => { dockProps.current!.onEdit({ kind: 'drop', panels: ['selector'], whole: false, target: { below: 1 } }); });
        await waitFor(() => { expect(dockProps.current!.layout).toMatchObject({ dir: 'column' }); });
        const rows = (dockProps.current!.layout as { children: { panels?: string[] }[] }).children;
        expect(rows.map(row => row.panels)).toEqual([['trend'], ['detail'], ['selector']]);
      });

      it.each(['scope', 'scrollport'] as const)('retires a row placement when the mounted workspace changes %s', async boundary => {
        const layoutCase = cases[0]!;
        const renderAt = (changed: boolean) => shell(
          <div data-replacement-scrollport style={{ overflowY: 'auto' }}>
            <div data-test-scrollport style={{ overflowY: 'auto' }}>
              <PanelWorkspace {...BASE} panels={makePanels('row')} presets={presets} initialPreset="matrix"
                initialMode="stack" compactBelow={0} persistenceScope={changed && boundary === 'scope' ? 'next' : 'first'} />
            </div>
          </div>
        );
        const view = render(renderAt(false));
        await ready();
        const workspace = document.querySelector('[data-panel-workspace]');
        const scroll = matrixScrollHarness('detail', { otherRow: { id: 'trend', top: 820 } });
        const replacement = document.querySelector<HTMLElement>('[data-replacement-scrollport]')!;
        try {
          act(() => { dockProps.current!.onEdit({ kind: 'drop', panels: ['trend'], whole: false, target: { below: 3 } }); });
          await sleep(30);
          expect(scroll.scrollport.scrollTop).toBe(820);
          if (boundary === 'scope') view.rerender(renderAt(true));
          else {
            scroll.scrollport.style.overflowY = 'visible';
            scroll.scrollport.scrollTop = 0;
          }
          expect(document.querySelector('[data-panel-workspace]') === workspace).toBe(true);
          const port = boundary === 'scope' ? scroll.scrollport : replacement;
          expect(scrollContainerOf(workspace as HTMLElement) === port).toBe(true);
          port.scrollTop = 45;
          await sleep(350);
          expect(port.scrollTop).toBe(45);
        } finally { scroll.restore(); }
      });

      it('keeps a delivered reveal in flight when its request prop is cleared', async () => {
        applyMotionPreference('on');
        const layoutCase = cases[0]!;
        seedCase(layoutCase, 'row');
        const view = render(renderMatrix(layoutCase, 'row'));
        await ready();
        const scroll = matrixScrollHarness('detail', { holdSmooth: true });
        try {
          view.rerender(renderMatrix(layoutCase, 'row', { panelId: 'detail', seq: 1, focus: true }));
          await waitFor(() => expect(tab('detail')).toHaveFocus());
          view.rerender(renderMatrix(layoutCase, 'row'));
          act(() => applyMotionPreference('reduce'));
          expect(scroll.scrollTo).toHaveBeenCalledTimes(2);
          expect(scroll.scrollport.scrollTop).toBe(460);
        } finally { scroll.restore(); }
      });

      it('focuses without scrolling in fit mode with Reduce selected', async () => {
        applyMotionPreference('reduce');
        const scroll = await openFocused(cases[1]!);
        try {
          await scroll.reveal();
          expect(scroll.scrollTo).not.toHaveBeenCalled();
          expect(scroll.scrollport.scrollTop).toBe(0);
        } finally { scroll.restore(); }
      });

      it('does not replay a completed stacked reveal when Reduce is chosen', async () => {
        applyMotionPreference('on');
        const scroll = await openFocused(cases[0]!);
        try {
          await scroll.reveal();
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          scroll.scrollport.scrollTop = 460;
          scroll.scrollport.dispatchEvent(new Event('scrollend'));
          scroll.scrollport.scrollTop = 150;
          act(() => applyMotionPreference('reduce'));
          expect(scroll.scrollTo).toHaveBeenCalledTimes(1);
          expect(scroll.scrollport.scrollTop).toBe(150);
        } finally { scroll.restore(); }
      });
    });

    const reopenMatrix = cases.flatMap(layoutCase =>
      (['row', 'below', 'none'] as const).map(placement => ({ ...layoutCase, placement })));

    it.each(reopenMatrix)('Reopen from Hidden Panels ($id, placement=$placement): activates, focuses and aligns by mode', async ({ placement, ...layoutCase }) => {
      seedCase(layoutCase, placement);
      render(renderMatrix(layoutCase, placement));
      await ready();
      // Activate detail first if inactive so its group menu hides detail, leaving selector active in shared groups.
      if (tab('detail').getAttribute('aria-selected') !== 'true') {
        await userEvent.click(tab('detail'));
        await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
      }
      await chooseFromMenu('상세 동작', '숨기기');
      await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
      if (layoutCase.sharedGroup) expect(tab('selector')).toHaveAttribute('aria-selected', 'true');

      const scroll = matrixScrollHarness('detail');
      try {
        await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
        await sleep(350);
        expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
        expect(tab('detail')).toHaveFocus();
        if (layoutCase.mode === 'stack') {
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        } else {
          expect(scroll.scrollTo).not.toHaveBeenCalled();
        }
        if (layoutCase.sharedGroup && placement === 'row') {
          // Saved slot is preserved: detail returns beside selector in the same tab group.
          expect(tab('detail').closest('.dv-groupview')).toBe(tab('selector').closest('.dv-groupview'));
        }
      } finally { scroll.restore(); }
    });

    it.each(cases)('Reopen via revealRequest restoreHidden ($id): activates, focuses and aligns by mode', async layoutCase => {
      seedCase(layoutCase, 'row');
      const view = render(renderMatrix(layoutCase, 'row'));
      await ready();
      if (tab('detail').getAttribute('aria-selected') !== 'true') {
        await userEvent.click(tab('detail'));
        await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
      }
      await chooseFromMenu('상세 동작', '숨기기');
      await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
      const scroll = matrixScrollHarness('detail');
      try {
        view.rerender(renderMatrix(layoutCase, 'row', { panelId: 'detail', seq: 1, restoreHidden: true, exitMaximize: true, focus: true }));
        await sleep(350);
        expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
        expect(tab('detail')).toHaveFocus();
        if (layoutCase.mode === 'stack') {
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
        } else {
          expect(scroll.scrollTo).not.toHaveBeenCalled();
        }
      } finally { scroll.restore(); }
    });

    it.each([
      { mode: 'stack' as const, placement: 'row' as const },
      { mode: 'stack' as const, placement: 'none' as const },
      { mode: 'fit' as const, placement: 'row' as const },
      { mode: 'fit' as const, placement: 'none' as const },
    ])('Reopen from Hidden Panels ends another panel maximize regardless of placement ($mode, placement=$placement)', async ({ mode, placement }) => {
      const layoutCase: LayoutCase = mode === 'stack'
        ? { id: 'L6-other', mode: 'stack', sharedGroup: true, active: 'selector' }
        : { id: 'L5', mode: 'fit', sharedGroup: true, active: 'selector' };
      seedCase(layoutCase, placement);
      render(renderMatrix(layoutCase, placement));
      await ready();
      await userEvent.click(tab('detail'));
      await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
      await chooseFromMenu('상세 동작', '숨기기');
      await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
      const scroll = matrixScrollHarness('detail');
      try {
        if (mode === 'stack') scroll.scrollport.scrollTop = 40;
        fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
        expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
        if (mode === 'stack') scroll.scrollport.scrollTop = 0;
        await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
        await sleep(350);
        expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
        expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
        expect(tab('detail')).toHaveFocus();
        if (mode === 'stack') {
          expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          expect(scroll.scrollport.scrollTop).toBe(460);
        } else {
          expect(scroll.scrollTo).not.toHaveBeenCalled();
        }
      } finally { scroll.restore(); }
    });

    describe('hidden-panel reopen coverage (C8, C9)', () => {
      it.each([
        { mode: 'fit' as const, placement: 'below' as const },
        { mode: 'fit' as const, placement: 'none' as const },
        { mode: 'stack' as const, placement: 'below' as const },
        { mode: 'stack' as const, placement: 'none' as const },
      ])('preserves moved tab-group place on Hidden Panels reopen ($mode, placement=$placement)', async ({ mode, placement }) => {
        // Move `below` into `selector` (neither primary nor bottom row) and `none` into `trend` (not first non-primary group) so default fallback always lands elsewhere.
        const layoutCase: LayoutCase = placement === 'below'
          ? { id: 'L2', mode, sharedGroup: false, active: 'detail' }
          : { id: mode === 'fit' ? 'L5' : 'L6-other', mode, sharedGroup: true, active: 'selector' };
        const destination = placement === 'below' ? 'selector' : 'trend';
        const moveLabel = placement === 'below' ? '선택기 묶음으로 옮기기' : '추세 묶음으로 옮기기';
        seedCase(layoutCase, placement);
        render(renderMatrix(layoutCase, placement));
        await ready();
        if (tab('detail').getAttribute('aria-selected') !== 'true') {
          await userEvent.click(tab('detail'));
          await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
        }
        await chooseFromMenu('상세 동작', moveLabel);
        await waitFor(() => expect(tab('detail').closest('.dv-groupview')).toBe(tab(destination).closest('.dv-groupview')));
        await chooseFromMenu('상세 동작', '숨기기');
        await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());

        const scroll = matrixScrollHarness('detail');
        try {
          await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
          await sleep(350);
          expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
          expect(tab('detail').closest('.dv-groupview')).toBe(tab(destination).closest('.dv-groupview'));
          expect(tab('detail')).toHaveFocus();
          if (mode === 'stack') {
            expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          } else {
            expect(scroll.scrollTo).not.toHaveBeenCalled();
          }
        } finally { scroll.restore(); }
      });

      it.each([
        { mode: 'fit' as const, placement: 'below' as const },
        { mode: 'fit' as const, placement: 'none' as const },
        { mode: 'stack' as const, placement: 'below' as const },
        { mode: 'stack' as const, placement: 'none' as const },
      ])('preserves own-row place on Hidden Panels reopen ($mode, placement=$placement)', async ({ mode, placement }) => {
        const layoutCase: LayoutCase = { id: 'L2', mode, sharedGroup: false, active: 'detail' };
        seedCase(layoutCase, placement);
        render(renderMatrix(layoutCase, placement));
        await ready();
        await chooseFromMenu('상세 동작', '숨기기');
        await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());

        const scroll = matrixScrollHarness('detail');
        try {
          await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
          await sleep(350);
          expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
          expect(tab('detail').closest('.dv-groupview')).not.toBe(tab('trend').closest('.dv-groupview'));
          expect(tab('detail').closest('.dv-groupview')).not.toBe(tab('selector').closest('.dv-groupview'));
          expect(tab('detail')).toHaveFocus();
          if (mode === 'stack') {
            expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          } else {
            expect(scroll.scrollTo).not.toHaveBeenCalled();
          }
        } finally { scroll.restore(); }
      });

      it.each(['fit', 'stack'] as const)('Reopen from Hidden Panels ends another panel maximize for below placement (%s)', async mode => {
        const layoutCase: LayoutCase = mode === 'stack'
          ? { id: 'L6-other', mode: 'stack', sharedGroup: true, active: 'selector' }
          : { id: 'L5', mode: 'fit', sharedGroup: true, active: 'selector' };
        seedCase(layoutCase, 'below');
        render(renderMatrix(layoutCase, 'below'));
        await ready();
        await userEvent.click(tab('detail'));
        await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
        await chooseFromMenu('상세 동작', '숨기기');
        await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
        const scroll = matrixScrollHarness('detail');
        try {
          if (mode === 'stack') scroll.scrollport.scrollTop = 40;
          fireEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
          expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
          if (mode === 'stack') scroll.scrollport.scrollTop = 0;
          await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
          await sleep(350);
          expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
          expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
          expect(tab('detail').closest('.dv-groupview')).toBe(tab('selector').closest('.dv-groupview'));
          expect(tab('detail')).toHaveFocus();
          if (mode === 'stack') {
            expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
            expect(scroll.scrollport.scrollTop).toBe(460);
          } else {
            expect(scroll.scrollTo).not.toHaveBeenCalled();
          }
        } finally { scroll.restore(); }
      });

      it.each([
        { mode: 'fit' as const, placement: 'row' as const },
        { mode: 'fit' as const, placement: 'below' as const },
        { mode: 'fit' as const, placement: 'none' as const },
        { mode: 'stack' as const, placement: 'row' as const },
        { mode: 'stack' as const, placement: 'below' as const },
        { mode: 'stack' as const, placement: 'none' as const },
      ])('reopens a moved hidden panel by chart selection / restoreHidden to its saved group ($mode, placement=$placement)', async ({ mode, placement }) => {
        const layoutCase: LayoutCase = placement === 'below'
          ? { id: 'L2', mode, sharedGroup: false, active: 'detail' }
          : { id: mode === 'fit' ? 'L5' : 'L6-other', mode, sharedGroup: true, active: 'selector' };
        const destination = placement === 'below' ? 'selector' : 'trend';
        const moveLabel = placement === 'below' ? '선택기 묶음으로 옮기기' : '추세 묶음으로 옮기기';
        seedCase(layoutCase, placement);
        function ChartSelectionTrigger() {
          const addition = useContext(AnalysisPanelAddContext);
          return <button type="button" onClick={() => addition?.onAdd({ source: 'chart/detail', mode: 'follow', inputs: {} })}>chart-select-detail</button>;
        }
        function ChartSelectionHost() {
          const [request, setRequest] = useState<PanelWorkspaceProps['revealRequest']>(null);
          return <div data-test-scrollport style={{ overflowY: 'auto' }} ref={element => {
            if (element) Object.defineProperty(element, 'clientHeight', { configurable: true, value: 900 });
          }}>
            <PanelWorkspace {...BASE} {...FOCUS_PROPS} panels={makePanels(placement)} presets={presets} initialPreset="matrix"
              initialMode={mode} compactBelow={0} revealRequest={request}
              toolbarActions={<ChartSelectionTrigger />}
              analysisPanelAddition={{
                items: [{ id: 'detail', title: PANELS[2]!.title }],
                onAdd: () => {
                  setRequest(current => ({ panelId: 'detail', seq: (current?.seq ?? 0) + 1, restoreHidden: true, exitMaximize: true, focus: true }));
                },
              }} />
          </div>;
        }
        render(shell(<ChartSelectionHost />));
        await ready();
        if (tab('detail').getAttribute('aria-selected') !== 'true') {
          await userEvent.click(tab('detail'));
          await waitFor(() => expect(tab('detail')).toHaveAttribute('aria-selected', 'true'));
        }
        await chooseFromMenu('상세 동작', moveLabel);
        await waitFor(() => expect(tab('detail').closest('.dv-groupview')).toBe(tab(destination).closest('.dv-groupview')));
        await chooseFromMenu('상세 동작', '숨기기');
        await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());

        const scroll = matrixScrollHarness('detail');
        try {
          fireEvent.click(screen.getByRole('button', { name: 'chart-select-detail' }));
          await sleep(350);
          expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
          expect(tab('detail').closest('.dv-groupview')).toBe(tab(destination).closest('.dv-groupview'));
          expect(tab('detail')).toHaveFocus();
          if (mode === 'stack') {
            expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          } else {
            expect(scroll.scrollTo).not.toHaveBeenCalled();
          }
        } finally { scroll.restore(); }
      });

      it.each(['fit', 'stack'] as const)('reopens a tab that was hidden while inactive after reload (%s)', async mode => {
        const spec: WorkspaceSpec = {
          panelIds: ['trend', 'selector', 'detail'],
          primaryId: 'trend',
          presets,
          initialPreset: 'matrix',
          initialMode: mode,
        };
        const ctx = { spec, viewport: { visible: 900, fitBaseline: 850, oneRow: 500 } };
        const startLayout = mode === 'fit'
          ? { mode: 'fit' as const, root: { type: 'branch' as const, dir: 'column' as const, sizes: [500_000, 500_000], children: [
            { type: 'group' as const, panels: ['trend', 'detail'], active: 'trend' },
            { type: 'group' as const, panels: ['selector'], active: 'selector' },
          ] } }
          : { mode: 'stack' as const, rows: [
            { node: { type: 'group' as const, panels: ['trend', 'detail'], active: 'trend' }, px: 360 },
            { node: { type: 'group' as const, panels: ['selector'], active: 'selector' }, px: 360 },
          ] };
        const initial = readWorkspace({ version: 2, preset: 'matrix', layout: startLayout }, spec, ctx);
        // Hide 'detail' while 'trend' is the active tab (inactive-tab hide in a non-default group).
        const hidden = applyCommand(initial, { type: 'hide', panelId: 'detail' }, ctx);
        seedStorage.setItem(KEY(), JSON.stringify(hidden));

        const layoutCase: LayoutCase = { id: mode === 'fit' ? 'L5' : 'L6-other', mode, sharedGroup: true, active: 'selector' };
        render(renderMatrix(layoutCase, 'none'));
        await ready();
        expect(screen.queryByRole('tab', { name: '상세' })).toBeNull();
        expect(tab('trend')).toHaveAttribute('aria-selected', 'true');

        const scroll = matrixScrollHarness('detail');
        try {
          await chooseFromMenu('숨긴 패널 1', '상세 다시 보기');
          await sleep(350);
          expect(tab('detail')).toHaveAttribute('aria-selected', 'true');
          expect(tab('detail').closest('.dv-groupview')).toBe(tab('trend').closest('.dv-groupview'));
          expect(tab('detail')).toHaveFocus();
          if (mode === 'stack') {
            expect(scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 460, behavior: 'smooth' });
          } else {
            expect(scroll.scrollTo).not.toHaveBeenCalled();
          }
        } finally { scroll.restore(); }
      });

      it.each([
        { action: 'hide' as const, sharedGroup: true, expectedFocus: 'selector' as const },
        { action: 'hide' as const, sharedGroup: false, expectedFocus: 'trend' as const },
        { action: 'delete' as const, sharedGroup: true, expectedFocus: 'selector' as const },
        { action: 'delete' as const, sharedGroup: false, expectedFocus: 'trend' as const },
      ])('moves focus to $expectedFocus after $action (sharedGroup=$sharedGroup)', async ({ action, sharedGroup, expectedFocus }) => {
        const layoutCase: LayoutCase = sharedGroup
          ? { id: 'L6-target', mode: 'stack', sharedGroup: true, active: 'detail' }
          : { id: 'L2', mode: 'stack', sharedGroup: false, active: 'detail' };
        seedCase(layoutCase, 'none');
        function RemovableHost() {
          const [removed, setRemoved] = useState(false);
          const basePanels = makePanels('none');
          const panels = removed
            ? basePanels.filter(panel => panel.id !== 'detail')
            : basePanels.map(panel => (panel.id === 'detail' ? { ...panel, onRemove: () => setRemoved(true) } : panel));
          return <PanelWorkspace {...BASE} {...FOCUS_PROPS} panels={panels} presets={presets} initialPreset="matrix"
            initialMode="stack" compactBelow={0} />;
        }
        render(shell(<RemovableHost />));
        await ready();
        await chooseFromMenu('상세 동작', action === 'hide' ? '숨기기' : '삭제');
        await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
        await sleep(350);
        expect(tab(expectedFocus)).toHaveFocus();
      });
    });
  });

  it('works the same inside the board host', async () => {
    const hosted = (request: PanelWorkspaceProps['revealRequest']) => shell(<WorkspaceCommandsHost><PanelWorkspace {...BASE} {...FOCUS_PROPS} revealRequest={request} /></WorkspaceCommandsHost>);
    const view = render(hosted(null));
    await ready();
    view.rerender(hosted({ panelId: 'detail', seq: 1 }));
    await waitFor(() => { expect(tab('detail')).toHaveAttribute('aria-selected', 'true'); });
    expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
  });

  describe('narrow without a compact preset (one tab group)', () => {
    const panel = (id: string) => document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`)!;
    const shownNarrow = async (id: string) => {
      await waitFor(() => { expect(tab(id)).toHaveAttribute('aria-selected', 'true'); });
      expect(panel(id)).toHaveAttribute('data-dock-visible', 'true');
    };
    const hosted = (request: PanelWorkspaceProps['revealRequest']) => shell(<WorkspaceCommandsHost><PanelWorkspace {...BASE} {...FOCUS_PROPS} revealRequest={request} /></WorkspaceCommandsHost>);

    it('standalone: the target becomes the shown panel, also when it is already active in its own group', async () => {
      const view = render(withRequest(null));
      await ready();
      observer.resize(600);
      await shownNarrow('trend');
      view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
      await shownNarrow('kpi');
      expect(panel('trend')).toHaveAttribute('data-dock-visible', 'false');
      // `selector` is the active tab of its original group, yet background in the narrow group.
      view.rerender(withRequest({ panelId: 'selector', seq: 2 }));
      await shownNarrow('selector');
      expect(mounts).toEqual({ trend: 1, selector: 1, detail: 1, kpi: 1 });
    });

    it('inside the board host', async () => {
      const view = render(hosted(null));
      await ready();
      observer.resize(600);
      await shownNarrow('trend');
      view.rerender(hosted({ panelId: 'detail', seq: 1 }));
      await shownNarrow('detail');
    });

    it('after the user picked another panel, a new reveal switches to the target and a later pick still works', async () => {
      const view = render(withRequest(null));
      await ready();
      observer.resize(600);
      await shownNarrow('trend');
      await userEvent.click(tab('detail'));
      await shownNarrow('detail');
      view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
      await shownNarrow('kpi');
      await userEvent.click(tab('selector'));
      await shownNarrow('selector');
    });

    it('a hidden panel stays hidden and focus stays outside', async () => {
      const view = render(withRequest(null));
      await ready();
      await chooseFromMenu('선택기 동작', '숨기기');
      await waitFor(() => { expect(tab('selector')).toBeNull(); });
      observer.resize(600);
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();
      view.rerender(withRequest({ panelId: 'selector', seq: 1 }));
      await settle();
      expect(tab('selector')).toBeNull();
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });

    it('wide stays unchanged: the target is active in its own group only', async () => {
      const view = render(withRequest(null));
      await ready();
      view.rerender(withRequest({ panelId: 'kpi', seq: 1 }));
      await waitFor(() => { expect(tab('kpi')).toHaveAttribute('aria-selected', 'true'); });
      expect(tab('trend')).toHaveAttribute('aria-selected', 'true');
      expect(document.querySelector('[data-dock-narrow="true"]')).toBeNull();
    });
  });
});


describe('visual density is independent of panel admission (#1141)', () => {
  it.each(['comfortable', 'compact'] as const)('%s changes gap while narrow admission keeps its own attribute', async density => {
    render(shell(<PageDensityProvider value={density}><PanelWorkspace {...BASE} compactPreset="stack" /></PageDensityProvider>));
    await ready();
    const workspace = document.querySelector('[data-panel-workspace]')!;
    expect(workspace).toHaveClass(density === 'compact' ? 'gap-1.5' : 'gap-2');
    expect(workspace).not.toHaveAttribute('data-workspace-compact');
    observer.resize(600);
    await waitFor(() => expect(workspace).toHaveAttribute('data-workspace-compact'));
    expect(workspace.getAttribute('data-workspace-density')).toBe(density === 'compact' ? 'compact' : null);
    expect(workspace).toHaveClass(density === 'compact' ? 'gap-1.5' : 'gap-2');
  });
});

describe('PanelWorkspace: 쌓기 기본값과 stackPreset (#701, ADR-0130)', () => {
  const COLUMN: PanelWorkspaceProps['presets'][number] = {
    id: 'column', label: { ko: '세로', en: 'Column' },
    layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend']), { type: 'branch', dir: 'row', sizes: [1, 1], children: [group(['selector']), group(['detail'])] }, group(['kpi'])] },
  };
  const WITH_STACK: Partial<PanelWorkspaceProps> = { presets: [...PRESETS, COLUMN], initialPreset: 'balanced', stackPreset: 'column', initialMode: undefined };
  const workspace = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
  const lastStored = () => storedValue(written().at(-1)!); // O-1 owner decision

  it('without initialMode an untouched workspace starts in stack, on stackPreset', async () => {
    mountWorkspace(WITH_STACK);
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'stack');
    expect(screen.getByRole('radio', { name: '세로' })).toBeChecked();
    expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(3);
  });

  it('initialMode fit still starts fitted on initialPreset', async () => {
    mountWorkspace({ ...WITH_STACK, initialMode: 'fit' });
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
    expect(screen.getByRole('radio', { name: '균형' })).toBeChecked();
  });

  it('a stored fit stays fit on its stored preset: the load rewrites nothing', async () => {
    save({ mode: 'fit' });
    setItem.mockClear();
    mountWorkspace(WITH_STACK);
    await ready();
    expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
    expect(screen.getByRole('radio', { name: '균형' })).toBeChecked();
    await sleep(400);
    expect(written()).toEqual([]);
  });

  it('the mode switch moves between the two presets while the arrangement is untouched, and keeps a layout the user chose', async () => {
    mountWorkspace(WITH_STACK);
    await ready();
    await choose('화면 맞춤');
    await waitFor(() => { expect(screen.getByRole('radio', { name: '균형' })).toBeChecked(); });
    await choose('아래로 쌓기');
    await waitFor(() => { expect(screen.getByRole('radio', { name: '세로' })).toBeChecked(); });
    // The user's own arrangement (a preset that is neither of the two) survives both switches.
    await choose('집중');
    await choose('화면 맞춤');
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    await choose('아래로 쌓기');
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
    await sleep(400);
    expect(lastStored()).toMatchObject({ preset: 'focus', mode: 'stack' });
  });

  it('a first view narrower than compactBelow shows fit at once and measures and stores no rows', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.hasAttribute('data-panel-workspace') ? 600 : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, width, height: 0, toJSON: () => ({}) };
    });
    observer.resize(600);
    try {
      mountWorkspace(WITH_STACK);
      await ready();
      expect(workspace()).toHaveAttribute('data-workspace-mode', 'fit');
      await sleep(400);
      expect(written()).toEqual([]); // O-1 owner decision
    } finally { rect.mockRestore(); }
  });
});

describe('row geometry and focus at the command boundary (#701 fix round)', () => {
  const COLUMN: PanelWorkspaceProps['presets'][number] = { id: 'column', label: { ko: '세로', en: 'Column' }, layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1, 1], children: PANELS.map(panel => group([panel.id])) } };
  const stackProps: Partial<PanelWorkspaceProps> = { presets: [COLUMN, ...PRESETS], initialPreset: 'column', initialMode: 'stack' };
  /** getComputedStyle calls on the workspace root made by the workspace itself (the row measurement `oneRowHeight`; testing-library's own queries read it too, so the call site is filtered). */
  const rootStyleReads = async (strict: boolean) => {
    const real = window.getComputedStyle.bind(window);
    const reads = vi.fn();
    storage.removeItem(KEY()); // O-1 owner decision
    const stackLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    vi.spyOn(window, 'getComputedStyle').mockImplementation(((element: Element, pseudo?: string | null) => { if (element.hasAttribute('data-panel-workspace')) { reads(new Error().stack); } return real(element, pseudo); }) as typeof window.getComputedStyle);
    try {
      const view = render(strict ? <StrictMode>{shell(<PanelWorkspace {...BASE} {...stackProps} />)}</StrictMode> : shell(<PanelWorkspace {...BASE} {...stackProps} />));
      await ready();
      await settle();
      reads.mockClear();
      fireEvent.click(await screen.findByRole('radio', { name: '집중' }));
      await settle();
      const count = reads.mock.calls.filter(([stack]) => String(stack).includes('PanelWorkspace.tsx')).length;
      view.unmount();
      return count;
    } finally { vi.restoreAllMocks(); Error.stackTraceLimit = stackLimit; }
  };

  it('a replayed state updater does not measure the DOM again: StrictMode (updaters run twice) reads as often as a plain render', async () => {
    const plain = await rootStyleReads(false);
    cleanup();
    const strict = await rootStyleReads(true);
    expect(plain).toBeGreaterThan(0);
    expect(strict).toBe(plain);
  });

  it('restoring from the panel menu puts focus on that panel\'s tab, not on body', async () => {
    mountWorkspace({ ...stackProps, initialMode: 'fit' });
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '추세 최대화' })[0]!);
    await waitFor(() => { expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument(); });
    await chooseFromMenu('추세 동작', '원래 크기로');
    await waitFor(() => { expect(document.activeElement).toBe(document.querySelector('[role="tab"][data-tab-panel-id="trend"]')); });
  });

  it('the maximize toggle button path keeps its own focus', async () => {
    mountWorkspace({ ...stackProps, initialMode: 'fit' });
    await ready();
    await userEvent.click(screen.getAllByRole('button', { name: '추세 최대화' })[0]!);
    const restore = await screen.findByRole('button', { name: '원래 크기로' });
    await userEvent.click(restore);
    await settle();
    expect(document.activeElement).not.toBe(document.body);
  });
});

it('reconciles added and removed panels without changing persistKey (#2028 SHE-24)', async () => {
  const { rerender } = mountWorkspace();
  await ready();
  const extra = { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <Probe id="extra" /> };
  rerender(shell(<PanelWorkspace {...BASE} panels={[...PANELS, extra]} />));
  await screen.findByRole('tab', { name: '추가' });
  rerender(shell(<PanelWorkspace {...BASE} panels={PANELS} />));
  await waitFor(() => expect(screen.queryByRole('tab', { name: '추가' })).toBeNull());
  expect(screen.getByRole('tab', { name: '추세' })).toBeInTheDocument();
});

describe('PanelWorkspace: placement below and pin (#2398)', () => {
  const extra = (placement?: 'below') => ({ id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <Probe id="extra" />, placement });

  it('a panel with placement below that joins the panels opens as a new last row, not a tab with the primary', async () => {
    const { rerender } = mountWorkspace({ presets: [PRESETS[1]!], initialPreset: 'focus' });
    await ready();
    rerender(shell(<PanelWorkspace {...BASE} presets={[PRESETS[1]!]} initialPreset="focus" panels={[...PANELS, extra('below')]} />));
    await screen.findByRole('tab', { name: '추가' });
    await waitFor(() => { expect(groups()).toContainEqual(['extra']); });
    expect(groups().find(panels => panels.includes('trend'))).toEqual(['trend']);
  });

  it('without placement the joining panel is a tab in the primary group (unchanged default)', async () => {
    const { rerender } = mountWorkspace({ presets: [PRESETS[1]!], initialPreset: 'focus' });
    await ready();
    rerender(shell(<PanelWorkspace {...BASE} presets={[PRESETS[1]!]} initialPreset="focus" panels={[...PANELS, extra()]} />));
    await screen.findByRole('tab', { name: '추가' });
    expect(groups().find(panels => panels.includes('trend'))).toEqual(['extra', 'trend']);
  });

  it('draws a pressed-state pin button only for a panel that opts in, and calls onToggle', async () => {
    const onToggle = vi.fn();
    mountWorkspace({ panels: PANELS.map(panel => panel.id === 'selector' ? { ...panel, pin: { pinned: true, onToggle } } : panel) });
    await ready();
    expect(screen.queryByRole('button', { name: '추세 고정' })).toBeNull();
    const pin = screen.getByRole('button', { name: '선택기 고정' });
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(pin);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe('PanelWorkspace: automatic fill row (#2518)', () => {
  const primary = PANELS[0]!;
  const extra = { ...PANELS[1]!, placement: 'below' as const, preferredHeight: 420 };
  const preset = { ...PRESETS[0]!, layout: group([primary.id]) };
  const fillSpec = {
    panelIds: [primary.id], primaryId: primary.id, presets: [preset], initialPreset: preset.id,
  };
  const separator = (index: number) => document.querySelector<HTMLElement>(`[data-dock-row-separator="${index}"]`)!;
  const heights = () => Array.from(document.querySelectorAll('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow')));

  function mountFill(initialTop: number, initialPanels: PanelWorkspaceProps['panels'] = [primary]) {
    let top = initialTop;
    const real = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-panel-workspace') ? new DOMRect(0, top, 1200, 600) : real.call(this);
    });
    const realHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!.get!;
    const clientHeight = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-workspace-scrollport') ? 900 : realHeight.call(this);
    });
    const contents = (panels: PanelWorkspaceProps['panels']) => shell(
      <div data-workspace-scrollport style={{ overflowY: 'auto' }}>
        <div data-before-workspace />
        <PanelWorkspace {...BASE} initialMode="stack" presets={[preset]} panels={panels} />
      </div>,
    );
    const view = render(contents(initialPanels));
    return {
      moveTo: (nextTop: number) => { top = nextTop; observer.touch(target => target.hasAttribute('data-before-workspace'), 1200); },
      panels: (panels: PanelWorkspaceProps['panels']) => view.rerender(contents(panels)),
      restore: () => { rect.mockRestore(); clientHeight.mockRestore(); },
    };
  }

  it('fills the visible area after a preceding sibling moves the workspace up', async () => {
    const view = mountFill(380);
    try {
      await ready();
      expect(heights()[0]).toBeGreaterThan(0);
      view.moveTo(160);
      await waitFor(() => { expect(heights()).toEqual([740]); });
      await advance(400);
      expect(storage.getItem(KEY())).toBeNull();
    } finally { view.restore(); }
  });

  it('omits automatically measured px from the saved stack state after 기본 배치', async () => {
    save({ mode: 'stack', rows: [320] }, { spec: fillSpec });
    const view = mountFill(160);
    try {
      await ready();
      fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
      await advance(400);
      const saved = storedPercent(storage, KEY())!; // O-1 owner decision
      expect(saved).toMatchObject({ mode: 'stack' });
      expect(saved).not.toHaveProperty('rows');
    } finally { view.restore(); }
  });

  it('keeps a resized row when the offset changes and a below panel opens and closes', async () => {
    const view = mountFill(300);
    try {
      await ready();
      fireEvent.keyDown(separator(0), { key: 'Home' });
      const resized = Number(separator(0).getAttribute('aria-valuemin'));
      expect(heights()).toEqual([resized]);
      view.moveTo(160);
      view.panels([primary, extra]);
      await screen.findByRole('tab', { name: '선택기' });
      expect(heights()[0]).toBe(resized);
      view.panels([primary]);
      await waitFor(() => { expect(heights()).toEqual([resized]); });
    } finally { view.restore(); }
  });

  it('keeps the automatic pair after a reload with the below panel open, then refills when it closes', async () => {
    const layout: PanelWorkspaceLayout = { type: 'branch', dir: 'column', sizes: [50, 50], children: [group([primary.id]), group([extra.id])] };
    save({ mode: 'stack', layout, rows: ['auto', 'auto'] }, { spec: { ...fillSpec, panelIds: [primary.id, extra.id] } });
    const view = mountFill(160, [primary, extra]);
    try {
      await ready();
      expect(heights()).toEqual([366, 366]);
      await advance(400);
      expect(storedPercent(storage, KEY())!).not.toHaveProperty('rows'); // O-1 owner decision
      view.panels([primary]);
      await waitFor(() => { expect(heights()).toEqual([740]); });
    } finally { view.restore(); }
  });

  it('shares the visible area evenly with a below panel and refills when it closes', async () => {
    const view = mountFill(160);
    try {
      await ready();
      view.panels([primary, extra]);
      await screen.findByRole('tab', { name: '선택기' });
      expect(heights()).toEqual([366, 366]);
      view.moveTo(280);
      await waitFor(() => { expect(heights()).toEqual([306, 306]); });
      // Half of what is left would fall under the 200px row minimum: each row keeps its own height and the page grows.
      view.moveTo(500);
      await waitFor(() => { expect(heights()).toEqual([400, 460]); });
      view.moveTo(160);
      await waitFor(() => { expect(heights()).toEqual([366, 366]); });
      view.panels([primary]);
      await waitFor(() => { expect(heights()).toEqual([740]); });
      view.panels([primary, extra]);
      await screen.findByRole('tab', { name: '선택기' });
      expect(heights()).toEqual([366, 366]);
      await chooseFromMenu('선택기 동작', '숨기기');
      await waitFor(() => { expect(heights()).toEqual([740]); });
    } finally { view.restore(); }
  });
});

describe('PanelWorkspace: standalone, no PlatformProvider (#1953)', () => {
  const standalone = (props: Partial<PanelWorkspaceProps> = {}) => render(<I18nProvider><PanelWorkspace {...BASE} {...props} /></I18nProvider>);
  const appStorage = () => {
    const memory = memoryStorage();
    const writes: [string, string][] = [];
    return { writes, memory, storage: { getItem: (key: string) => memory.getItem(key), setItem: (key: string, value: string) => { writes.push([key, value]); memory.setItem(key, value); } } };
  };

  it('renders under I18nProvider alone and keeps the layout in memory without persistence', async () => {
    standalone();
    await screen.findAllByRole('tab');
    await choose('집중');
    await waitFor(() => { expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]); });
    await sleep(400);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('writes under the injected key through the injected storage, and restores it on the next mount', async () => {
    const app = appStorage();
    const view = standalone({ persistence: { key: 'app:alice:board', storage: app.storage } });
    await screen.findAllByRole('tab');
    await choose('집중');
    await waitFor(() => { expect(app.writes).toHaveLength(1); }, { timeout: 1000 });
    expect(app.writes[0]![0]).toBe('app:alice:board:v2'); // O-1 owner decision
    expect(storedValue(app.writes[0]!)).toMatchObject({ v: 1, preset: 'focus' }); // O-1 owner decision
    expect(setItem).not.toHaveBeenCalled();
    view.unmount();
    standalone({ persistence: { key: 'app:alice:board', storage: app.storage } });
    await screen.findAllByRole('tab');
    expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
  });

  it('flushes a change on unmount within the delay through the injected storage', async () => {
    const app = appStorage();
    const view = standalone({ persistence: { key: 'app:board', storage: app.storage } });
    await screen.findAllByRole('tab');
    await choose('집중');
    expect(app.writes).toEqual([]);
    view.unmount();
    expect(app.writes.map(([key]) => key)).toEqual(['app:board:v2']); // O-1 owner decision
    expect(storedValue(app.writes[0]!)).toMatchObject({ preset: 'focus' }); // O-1 owner decision
    expect(setItem).not.toHaveBeenCalled();
  });

  it('defaults the injected key to localStorage and survives a storage that throws', async () => {
    standalone({ persistence: { key: 'app:board' } });
    await screen.findAllByRole('tab');
    await choose('쌓기');
    await waitFor(() => { expect(setItem.mock.calls.map(([key]) => key)).toEqual(['app:board:v2']); }, { timeout: 1000 }); // O-1 owner decision
    cleanup();
    const failing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const view = standalone({ persistence: { key: 'app:board', storage: failing } });
    await screen.findAllByRole('tab');
    await choose('집중');
    await waitFor(() => { expect(groups()).toEqual([['trend'], ['detail', 'kpi', 'selector']]); });
    await sleep(400);
    expect(() => { view.unmount(); }).not.toThrow();
  });

  it('ignores persistence inside a PlatformProvider: the platform key and localStorage stay', async () => {
    const app = appStorage();
    mountWorkspace({ persistence: { key: 'app:shared', storage: app.storage } });
    await ready();
    await choose('집중');
    await waitFor(() => { expect(written()).toHaveLength(1); }, { timeout: 1000 });
    expect(written()[0]![0]).toBe(KEY()); // O-1 owner decision
    expect(app.writes).toEqual([]);
  });
});

describe('PanelWorkspace: minimize (#2359)', () => {
  const minimizable = (summary?: string): PanelWorkspaceProps['panels'] => PANELS.map(panel => panel.id === 'selector' ? { ...panel, minimize: summary === undefined ? {} : { summary: { ko: summary, en: summary } } } : panel);

  it('without the option a panel header has no minimize button and the toolbar no chip', async () => {
    mountWorkspace();
    await ready();
    expect(screen.queryByRole('button', { name: /최소화/ })).toBeNull();
    expect(document.querySelector('[data-workspace-minimized]')).toBeNull();
  });

  it('legacy minimize summary appears in the top tab; no minimize button; peek and pin restore it', async () => {
    mountWorkspace({ panels: minimizable('PM 6/6 · Motion 4/4') });
    await ready();
    expect(screen.queryByRole('button', { name: '추세 최소화' })).toBeNull();
    expect(screen.queryByRole('button', { name: '선택기 최소화' })).toBeNull();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await settle();
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="selector"]')).toBeNull(); });
    const chip = screen.getByRole('button', { name: '선택기 · PM 6/6 · Motion 4/4' });
    expect(chip).toHaveTextContent('선택기 · PM 6/6 · Motion 4/4');
    await waitFor(() => { expect(chip).toHaveFocus(); });
    expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
    await userEvent.click(chip);
    await settle();
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="selector"]')).not.toBeNull(); });
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    expect(document.querySelector('[data-workspace-minimized]')).toBeNull();
    await waitFor(() => { expect(screen.getByRole('tab', { name: /선택기/ })).toHaveFocus(); });
  });

  it('a legacy minimize declaration without summary shows its title only when collapsed from the ⋯ menu', async () => {
    mountWorkspace({ panels: minimizable() });
    await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    const chip = await screen.findByRole('button', { name: '선택기' });
    expect(within(chip).getByText('선택기', { exact: true })).toBeVisible();
  });
});

describe('PanelWorkspace: toolbarActions (#2416)', () => {
  it('draws the menu\'s actions at the end of the workspace toolbar', async () => {
    mountWorkspace({ toolbarActions: <button type="button">패널 추가</button> });
    await ready();
    const toolbar = screen.getByRole('toolbar');
    expect(within(toolbar).getByRole('button', { name: '패널 추가' }).closest('[data-workspace-actions]')).not.toBeNull();
  });

  it('inside a command host, where no toolbar is drawn, the actions get their own row', async () => {
    render(shell(<WorkspaceCommandsHost><PanelWorkspace {...BASE} toolbarActions={<button type="button">패널 추가</button>} /></WorkspaceCommandsHost>));
    await ready();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.getByRole('button', { name: '패널 추가' }).closest('[data-workspace-actions]')).not.toBeNull();
  });

  it('without the prop nothing is added', async () => {
    const { container } = mountWorkspace();
    await ready();
    expect(container.querySelector('[data-workspace-actions]')).toBeNull();
  });
});

describe('PanelWorkspace: edges, peek and float (#2435)', () => {
  const edge = (id: string) => document.querySelector<HTMLElement>(`[data-workspace-edge-panel="${id}"]`)!;
  const floating = (id: string) => document.querySelector(`[data-dock-floating="${id}"]`);
  const mockCompactTopChips = () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-workspace-edge-measure')) return new DOMRect(0, 0, 320, 32);
      if (this.dataset.workspaceEdge === 'top') return new DOMRect(0, 0, 319, 36);
      return realRect.call(this);
    });
  };
  it.each([
    { width: 800, compactBelow: undefined, expectedGroups: 1 },
    { width: 600, compactBelow: 0, expectedGroups: 4 },
    { width: 1000, compactBelow: 1100, expectedGroups: 1 },
  ])('compactBelow=$compactBelow preserves its projection at $width independently of edges', async ({ width, compactBelow, expectedGroups }) => {
    mountWorkspace({ compactBelow }); await ready();
    observer.resize(width); await settle();
    await waitFor(() => expect(groups()).toHaveLength(expectedGroups));
    expect(document.querySelector('[data-dock-narrow]')).toHaveAttribute('data-dock-narrow', String(expectedGroups === 1));
    expect(written()).toEqual([]);
  });
  it('docks a floating tab dropped on the bottom band as the last row (#4700)', async () => {
    mountWorkspace({ initialMode: 'stack' }); await ready();
    await chooseFromMenu('선택기 동작', '띄우기');
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    const tab = floating('selector')!.querySelector('[data-tab-panel-id="selector"]')!;
    fireEvent.dragStart(tab);
    const strip = document.querySelector('[data-dock-drop-below]')!;
    expect(fireEvent.dragOver(strip)).toBe(false);
    fireEvent.drop(strip);
    await waitFor(() => expect(floating('selector')).toBeNull());
    const rows = (dockProps.current!.layout as { children: { panels?: string[] }[] }).children;
    expect(rows.at(-1)?.panels).toEqual(['selector']);
  });
  it.each(['pin', 'close'] as const)('direct floating %s cannot steal focus from the next group menu', async action => {
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '띄우기');
    await userEvent.click(screen.getByRole('button', { name: action === 'pin' ? '고정해서 펼치기' : '접기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    await settle();
    const trigger = screen.getByRole('button', { name: '추세 동작' });
    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await settle();
    expect(trigger).toHaveFocus();
  });
  it('only plain hidden panels appear in the hidden list; narrow width includes edge panels again', async () => {
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    await chooseFromMenu('상세 동작', '위로 접기');
    expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
    await chooseFromMenu('지표 동작', '숨기기');
    expect(edge('kpi')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
    expect(screen.getByRole('menuitem', { name: '지표 다시 보기' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /선택기 다시 보기|상세 다시 보기/ })).toBeNull();
    await userEvent.keyboard('{Escape}');
    observer.resize(691); await settle();
    expect(screen.getByRole('button', { name: '숨긴 패널 3' })).toBeEnabled();
  });
  it('plain hide removes a stacked row without adding an edge strip or another workspace gap', async () => {
    mountWorkspace({ initialMode: 'stack', presets: [{ id: 'rows', label: { ko: '줄', en: 'Rows' }, layout: { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [group(['trend', 'selector']), group(['kpi']), group(['detail'])] } }], initialPreset: 'rows' });
    await ready();
    await waitFor(() => expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(3));
    const before = Array.from(document.querySelectorAll('[data-dock-row-separator]')).map(el => Number(el.getAttribute('aria-valuenow')));
    await chooseFromMenu('상세 동작', '숨기기');
    expect(Array.from(document.querySelectorAll('[data-dock-row-separator]')).map(el => Number(el.getAttribute('aria-valuenow')))).toEqual(before.slice(0, 2));
    expect(document.querySelector('[data-workspace-edge]')).toBeNull();
    expect(document.querySelector('[data-dock-rows]')).toHaveStyle({ '--dock-rows-box': `${before[0]! + before[1]! + 8}px` });
  });
  it('puts the plain top chip row above a 36px left rail and the remaining dock track, outside a frame without card classes (#3999)', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await chooseFromMenu('상세 동작', '왼쪽으로 접기');
    const top = edge('selector').closest('[data-workspace-edge="top"]')!;
    const left = edge('detail').closest('[data-workspace-edge="left"]')!;
    const dock = document.querySelector('[data-workspace-dock]')!;
    const row = dock.parentElement!;
    const frame = row.parentElement!;
    expect(frame).toHaveAttribute('data-workspace-frame');
    expect(frame.className).toBe('flex min-w-0 flex-col min-h-0 flex-1');
    expect(row.className).toBe('grid min-w-0 grid-cols-[var(--workspace-free-start)_minmax(0,1fr)] min-h-0 flex-1');
    // Without a DrillLayout the chips are a plain row of the workspace column: no border, card or painted surface.
    const topRow = top.parentElement!;
    expect(topRow.parentElement).toHaveAttribute('data-panel-workspace');
    expect(topRow.nextElementSibling).toBe(frame);
    expect(`${topRow.className} ${top.className}`).not.toMatch(/border|rounded|bg-surface/);
    expect(left).toHaveStyle({ '--workspace-rail-width': '36px' });
    expect(left).toHaveClass('col-start-1');
    expect(row).toHaveStyle({ '--workspace-free-start': '36px' });
    expect(dock).toHaveClass('col-start-2');
  });
  it('top edge keeps its focus indicator inside the scroll clip', async () => {
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    expect(edge('selector')).toBeInTheDocument();
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toMatch(/\[data-workspace-edge="top"\] > \[data-workspace-edge-panel\]:focus-visible \{[^}]*outline-offset: -2px;/);
  });
  it('top chips keep their icon, accessible name and focus when the strip narrows and widens', async () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    let available = 320;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-workspace-edge-measure')) return new DOMRect(0, 0, 320, 32);
      if (this.dataset.workspaceEdge === 'top') return new DOMRect(0, 0, available, 36);
      return realRect.call(this);
    });
    try {
      mountWorkspace({ panels: PANELS.map(p => p.id === 'selector' ? { ...p, icon: House, collapse: { summary: { ko: '조건', en: 'Conditions' } } } : p) });
      await ready();
      await chooseFromMenu('선택기 동작', '위로 접기');
      await chooseFromMenu('상세 동작', '위로 접기');
      const toolbar = screen.getByRole('toolbar', { name: '위쪽 접힌 패널' });
      const chip = within(toolbar).getByRole('button', { name: '선택기 · 조건' });
      expect(chip.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(chip).toHaveTextContent('선택기 · 조건');
      expect(chip).toHaveAttribute('title', '선택기 · 조건');
      act(() => chip.focus());
      available = 319;
      observer.touch(target => target === toolbar, available);
      expect(chip).toHaveFocus();
      expect(chip).toHaveAccessibleName('선택기 · 조건');
      expect(chip).not.toHaveTextContent('선택기');
      expect(edge('detail')).toHaveTextContent(/^상$/);
      await userEvent.tab();
      await userEvent.tab({ shift: true });
      expect(chip).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent('선택기 · 조건');
      available = 320;
      observer.touch(target => target === toolbar, available);
      expect(chip).toHaveTextContent('선택기 · 조건');
      expect(chip).toHaveFocus();
    } finally {
      rect.mockRestore();
    }
  });
  it.each([
    { placement: 'top', collapse: '위로 접기', next: '{ArrowRight}' },
    { placement: 'left', collapse: '왼쪽으로 접기', next: '{ArrowDown}' },
  ])('closes peek and restores focus with one Escape while another $placement edge tooltip is open', async ({ collapse, next }) => {
    const rect = mockCompactTopChips();
    try {
      mountWorkspace();
      await ready();
      await chooseFromMenu('선택기 동작', collapse);
      await chooseFromMenu('상세 동작', collapse);
      const chip = edge('selector');
      await userEvent.click(chip);
      expect(floating('selector')).not.toBeNull();
      await userEvent.keyboard(next);
      expect(edge('detail')).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent('상세');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => {
        expect(floating('selector')).toBeNull();
        expect(chip).toHaveFocus();
      });
    } finally {
      rect.mockRestore();
    }
  });
  it('keeps the tooltip hidden when the open icon-only top chip regains focus', async () => {
    const rect = mockCompactTopChips();
    try {
      mountWorkspace();
      await ready();
      await chooseFromMenu('선택기 동작', '위로 접기');
      const chip = edge('selector');
      expect(chip).toHaveTextContent(/^선$/);
      await userEvent.click(chip);
      expect(floating('selector')).not.toBeNull();
      act(() => chip.blur());
      act(() => chip.focus());
      expect(chip).toHaveFocus();
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      rect.mockRestore();
    }
  });
  it('does not describe the open icon-only top chip by a tooltip that is not rendered', async () => {
    const rect = mockCompactTopChips();
    try {
      mountWorkspace();
      await ready();
      await chooseFromMenu('선택기 동작', '위로 접기');
      const chip = edge('selector');
      await userEvent.click(chip);
      expect(floating('selector')).not.toBeNull();
      act(() => chip.blur());
      act(() => chip.focus());
      expect(chip).toHaveFocus();
      expect(chip).not.toHaveAttribute('aria-describedby');
    } finally {
      rect.mockRestore();
    }
  });
  it('marks the peeked top chip as pressed with the selected fill and border', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await chooseFromMenu('상세 동작', '위로 접기');
    const chip = edge('selector');
    expect(chip).toHaveClass('aria-pressed:bg-surface-row-selected', 'aria-pressed:border-border-selected');
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(chip);
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    expect(edge('detail')).toHaveAttribute('aria-pressed', 'false');
    await userEvent.keyboard('{Escape}');
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  });
  it('top chip keyboard walk keeps one tab stop, wraps and opens peek with Enter and Space', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await chooseFromMenu('상세 동작', '위로 접기');
    const first = edge('selector');
    const last = edge('detail');
    expect([first, last].filter(chip => chip.tabIndex === 0)).toHaveLength(1);
    act(() => first.focus());
    expect(first).toHaveAttribute('tabindex', '0');
    expect(last).toHaveAttribute('tabindex', '-1');
    await userEvent.keyboard('{ArrowLeft}');
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute('tabindex', '0');
    expect(first).toHaveAttribute('tabindex', '-1');
    await userEvent.keyboard('{ArrowRight}');
    expect(first).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(last).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(first).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(first).toHaveFocus());
    await userEvent.keyboard('{ArrowRight} ');
    await waitFor(() => expect(floating('detail')).not.toBeNull());
  });
  it.each(['왼쪽으로 접기', '위로 접기'])('%s unmounts; peek, pin and float keep queries and parent zoom/legend state', async action => {
    function Stateful() {
      // Query ownership survives collapse just like zoom/legend ownership; a panel receives the Kernel answer.
      const query = useMenuQuery(endpoint, { page: 2 });
      const [zoom, setZoom] = useState(1);
      const [legend, setLegend] = useState(true);
      return <><button onClick={() => { setZoom(2); setLegend(false); }}>zoom</button><span data-testid="view-state">{zoom}:{String(legend)}</span><PanelWorkspace {...BASE} panels={PANELS.map(p => p.id === 'selector' ? { ...p, render: () => <span data-testid="cached-panel">{query.status}</span> } : p)} /></>;
    }
    render(shell(<Stateful />));
    await ready();
    await waitFor(() => expect(screen.getByTestId('cached-panel')).toHaveTextContent('done'));
    await userEvent.click(screen.getByRole('button', { name: 'zoom' }));
    const calls = menuQuery.mock.calls.length;
    await chooseFromMenu('선택기 동작', action);
    expect(document.querySelector('[data-dock-panel="selector"]')).toBeNull();
    expect(edge('selector')).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId('cached-panel')).toHaveTextContent('done'));
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    await chooseFromMenu('선택기 동작', '띄우기');
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    expect(menuQuery).toHaveBeenCalledTimes(calls);
    expect(screen.getByTestId('view-state')).toHaveTextContent('2:false');
  });
  it('places the left rail tooltip below its trigger to clear the dock header', async () => {
    mountWorkspace();
    await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    await userEvent.hover(edge('selector'));
    expect((await screen.findByRole('tooltip')).closest('[data-side]')).toHaveAttribute('data-side', 'bottom');
  });
  it.each([
    { id: 'selector', offset: 44 },
    { id: 'detail', offset: 8 },
    { id: 'kpi', offset: 4 },
  ])('positions the $id rail tooltip $offset px below its trigger', async ({ id, offset }) => {
    save({ commands: [
      { type: 'collapse', panelId: 'selector', edge: 'left' },
      { type: 'collapse', panelId: 'detail', edge: 'left' },
      { type: 'collapse', panelId: 'kpi', edge: 'left' },
    ] });
    mountWorkspace();
    await ready();
    await userEvent.hover(edge(id));
    const popper = (await screen.findByRole('tooltip')).closest<HTMLElement>('[data-radix-popper-content-wrapper]');
    await waitFor(() => expect(popper?.style.transform).toMatch(new RegExp(`, ${offset}px\\)$`)));
  });
  it('icon-only rail uses a focus/hover tooltip, and supports monograms and roving arrows', async () => {
    mountWorkspace({ panels: PANELS.map(p => p.id === 'selector' ? { ...p, icon: House, collapse: { summary: { ko: '조건', en: 'Conditions' } } } : p) });
    await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    await chooseFromMenu('상세 동작', '왼쪽으로 접기');
    expect(edge('selector')).toHaveAccessibleName('선택기 · 조건');
    expect(edge('selector').textContent).toBe('');
    expect(edge('detail')).toHaveTextContent('상');
    await userEvent.hover(edge('selector'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('선택기');
    await userEvent.unhover(edge('selector'));
    act(() => edge('selector').focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('선택기');
    fireEvent.keyDown(edge('selector'), { key: 'ArrowDown' });
    expect(edge('detail')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(floating('detail')).not.toBeNull());
  });
  it('peek closes on re-click, outside and Esc; menu consumes Esc before peek and maximize', async () => {
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).toBeNull());
    await userEvent.click(edge('selector'));
    await userEvent.click(document.body);
    await waitFor(() => expect(floating('selector')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
    await userEvent.keyboard('{Escape}');
    expect(floating('selector')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(floating('selector')).toBeNull());
    expect(edge('selector')).toHaveFocus();
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull());
  });
  it('float survives outside/Esc, offers keyboard placement/size, persists, reloads and X collapses to its edge', async () => {
    const view = mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    await userEvent.click(edge('selector'));
    await chooseFromMenu('선택기 동작', '띄우기');
    await userEvent.click(document.body); await userEvent.keyboard('{Escape}');
    expect(floating('selector')).not.toBeNull();
    for (const item of ['왼쪽 위', '가운데', '작게', '크게']) await chooseFromMenu('선택기 동작', item);
    await sleep(400);
    expect(storedValue(written().at(-1)!)).toMatchObject({ v: 1, floating: [expect.objectContaining({ panelId: 'selector', width: expect.any(Number) })] }); // O-1 owner decision
    view.unmount(); mountWorkspace(); await ready();
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '접기' }));
    expect(edge('selector').closest('[aria-orientation="vertical"]')).not.toBeNull();
  });
  it('opens a floating window at the standard inset after a peek', async () => {
    const inspectFloating = vi.fn<(floating?: DockFloating) => void>();
    dockProps.inspectFloating = inspectFloating;
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    expect(edge('selector')).toHaveAttribute('aria-expanded', 'true');
    expect(floating('selector')!.querySelector('[data-workspace-float-controls]')).toBeNull();
    const peekBox = inspectFloating.mock.lastCall?.[0]?.panels[0];
    inspectFloating.mockClear();
    await chooseFromMenu('선택기 동작', '띄우기');
    // The engine has no viewport geometry in jsdom. Check the box the workspace first asks it to open.
    const opened = inspectFloating.mock.calls.find(([config]) => config?.panels.length && !config.peekId)?.[0]?.panels[0];
    expect(opened).toEqual({ panelId: 'selector', x: 8, y: 8, width: 560, height: 440 });
    expect(opened).not.toEqual(peekBox);
    expect(edge('selector')).toBeNull();
    expect(floating('selector')!.querySelector('[data-workspace-float-controls]')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
    expect(screen.getByRole('menuitem', { name: '가운데' })).toBeInTheDocument();
  });
  it('pins a collapsed panel into its own column and marks its destination placed', async () => {
    function Destination() {
      const placed = useContext(AnalysisPanelAddContext)?.items.find(item => item.id === 'selector')?.placed;
      return <output aria-label="destination">{String(placed)}</output>;
    }
    mountWorkspace({
      panels: PANELS.map(panel => panel.primary ? { ...panel, render: () => <Destination /> } : panel),
      analysisPanelAddition: { items: [{ id: 'selector', title: PANELS[1]!.title, again: 'follow' }], onAdd: () => {} },
    });
    await ready();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    expect(screen.getByLabelText('destination')).toHaveTextContent('undefined');
    await userEvent.click(edge('selector'));
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    await sleep(400);
    // The edge stays remembered (#2435); only hidden panels count as collapsed.
    expect(storedValue(written().at(-1)!).collapsed?.selector).toBe('left'); // O-1 owner decision
    expect(screen.getByLabelText('destination')).toHaveTextContent('true');
    expect(groups()).toEqual([['selector'], ['kpi'], ['trend'], ['detail']]);
  });
  it('pins a collapsed declared bottom row without splitting it beside an upper pane (#3450)', async () => {
    mountWorkspace({
      panels: PANELS.filter(panel => panel.id !== 'kpi').map(panel => panel.id === 'detail' ? { ...panel, placement: 'below' as const } : panel),
      presets: [{ id: 'rows', label: { ko: '줄', en: 'Rows' }, layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: [
        { type: 'branch', dir: 'row', sizes: [40, 60], children: [group(['selector']), group(['trend'])] }, group(['detail']),
      ] } }],
      initialPreset: 'rows',
    });
    await ready();
    await chooseFromMenu('상세 동작', '왼쪽으로 접기');
    await userEvent.click(edge('detail'));
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    await sleep(400);
    const layout = storedValue(written().at(-1)!).layout; // O-1 owner decision
    // A declared bottom row never gets a new split beside an upper pane; its row placement on pin is the older pin-open path (main).
    // A lone `detail` pane is allowed only as a direct child of a root column (its own bottom row); anywhere else it sits beside an upper pane.
    type Node = { type: string; dir?: string; panels?: string[]; children?: Node[] };
    const lone = (node: Node) => node.type === 'group' && node.panels!.length === 1 && node.panels![0] === 'detail';
    const besideUpper = (node: Node, root: boolean): boolean => node.type === 'branch'
      && ((!(root && node.dir === 'column') && node.children!.some(lone)) || node.children!.some(child => besideUpper(child, false)));
    expect(besideUpper(layout, true)).toBe(false);
  });
  describe('pins a collapsed declared bottom row back into its own row (#3479)', () => {
    type Saved = { type: string; dir?: string; sizes?: number[]; panels?: string[]; children?: Saved[] };
    /** The saved layout as nested ids with each branch's exact percent shares. */
    const shape = (node: Saved): unknown => node.type === 'group' ? node.panels!
      : { [node.dir!]: node.children!.map(shape), shares: node.sizes!.map(size => size) };
    const below = (ids: string[]) => PANELS.map(panel => ids.includes(panel.id) ? { ...panel, placement: 'below' as const } : panel);
    const pinFromLeft = async (id: string, title: string) => {
      await chooseFromMenu(`${title} 동작`, '왼쪽으로 접기');
      await userEvent.click(edge(id));
      await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
      await sleep(400);
    };
    const top: PanelWorkspaceLayout = { type: 'branch', dir: 'row', sizes: [40, 60], children: [group(['selector']), group(['trend'])] };

    it('returns to its own bottom row with the preset 60/40 shares', async () => {
      mountWorkspace({
        panels: below(['detail']).filter(panel => panel.id !== 'kpi'),
        presets: [{ id: 'rows', label: { ko: '줄', en: 'Rows' }, layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: [top, group(['detail'])] } }],
        initialPreset: 'rows',
      });
      await ready();
      await pinFromLeft('detail', '상세');
      expect(shape(storedValue(written().at(-1)!).layout)).toEqual({ column: [{ row: [['selector'], ['trend']], shares: [40, 60] }, ['detail']], shares: [60, 40] }); // O-1 owner decision
    });

    it('keeps the order and shares of three bottom rows when the middle one is pinned (R4-1)', async () => {
      mountWorkspace({
        panels: below(['detail', 'kpi']),
        presets: [{ id: 'rows', label: { ko: '줄', en: 'Rows' }, layout: { type: 'branch', dir: 'column', sizes: [50, 35, 15], children: [top, group(['detail']), group(['kpi'])] } }],
        initialPreset: 'rows',
      });
      await ready();
      await pinFromLeft('detail', '상세');
      expect(shape(storedValue(written().at(-1)!).layout)).toEqual({ column: [{ row: [['selector'], ['trend']], shares: [40, 60] }, ['detail'], ['kpi']], shares: [50, 35, 15] }); // O-1 owner decision
    });

    it('keeps the preset shares when a bottom row the preset does not name is hidden first (R4-2)', async () => {
      mountWorkspace({
        panels: below(['detail', 'kpi']),
        presets: [{ id: 'rows', label: { ko: '줄', en: 'Rows' }, layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: [top, group(['detail'])] } }],
        initialPreset: 'rows',
      });
      await ready();
      await chooseFromMenu('지표 동작', '숨기기');
      await pinFromLeft('detail', '상세');
      expect(shape(storedValue(written().at(-1)!).layout)).toEqual({ column: [{ row: [['selector'], ['trend']], shares: [40, 60] }, ['detail']], shares: [60, 40] }); // O-1 owner decision
    });
  });
  it('primary and opt-outs have no forbidden actions; edges limits the menu', async () => {
    mountWorkspace({ edges: ['top'], panels: PANELS.map(p => p.id === 'selector' ? { ...p, collapse: false, float: false } : p) }); await ready();
    for (const name of ['추세 동작', '선택기 동작']) {
      await userEvent.click(screen.getByRole('button', { name }));
      expect(screen.queryByRole('menuitem', { name: /접기|띄우기/ })).toBeNull();
      await userEvent.keyboard('{Escape}');
    }
    await userEvent.click(screen.getByRole('button', { name: '상세 동작' }));
    expect(screen.queryByRole('menuitem', { name: '왼쪽으로 접기' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '위로 접기' })).toBeInTheDocument();
  });
  it('below 692 strips and float turn off; hidden list restores panels and widening keeps float preference', async () => {
    mountWorkspace(); await ready();
    await chooseFromMenu('선택기 동작', '위로 접기');
    await chooseFromMenu('상세 동작', '띄우기');
    observer.resize(691); await settle();
    expect(document.querySelector('[data-workspace-edge-panel]')).toBeNull();
    expect(floating('detail')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '지표 동작' }));
    expect(screen.queryByRole('menuitem', { name: '띄우기' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 2' }));
    await userEvent.click(screen.getByRole('menuitem', { name: '선택기 다시 보기' }));
    observer.resize(1200); await settle();
    await waitFor(() => expect(floating('detail')).not.toBeNull());
  });
  it('uses the workspace width once: a left rail cannot independently narrow the inner dock (#2435)', async () => {
    mountWorkspace(); await ready();
    observer.resize(710); await settle();
    await chooseFromMenu('선택기 동작', '왼쪽으로 접기');
    observer.touch(target => target.hasAttribute('data-dock-layout'), 674); await settle();
    await userEvent.click(edge('selector'));
    await waitFor(() => expect(floating('selector')).not.toBeNull());
  });
});

it.each(['settings', 'runs'])('joins the shared trend row after %s without remounting its surviving body', async first => {
  const primary = PANELS[0]!;
  const trends = ['settings', 'runs'].map(id => ({
    id, title: { ko: id, en: id }, placement: { row: 'trends' }, render: () => <Probe id={id} />,
  }));
  const props = { presets: [{ id: 'single', label: BASE.label, layout: group([primary.id]) }], initialPreset: 'single' };
  const view = (ids: string[]) => shell(<PanelWorkspace {...BASE} {...props} panels={[primary, ...trends.filter(panel => ids.includes(panel.id))]} />);
  const { rerender } = render(view([first]));
  await ready();
  const survivor = await screen.findByTestId(`probe-${first}`);
  const [top, bottom] = ['trend', 'settings'];
  rerender(view(['settings', 'runs']));
  await screen.findByTestId('probe-runs');
  const original = dockProps.current!.layout as { children: { type: string }[] };
  expect(original.children.map(row => row.type)).toEqual(['group', 'branch']);
  const resized = { ...original, sizes: [62, 38], children: [original.children[0], { ...original.children[1], sizes: [31, 69] }] };
  act(() => dockProps.current!.onEdit({ kind: 'structure', root: decodeV1Tree(resized)! }));
  rerender(view([first]));
  await waitFor(() => expect(dockProps.current!.layout).toMatchObject({ children: [{ panels: [top] }, { panels: [first] }] }));
  rerender(view(['settings', 'runs']));
  await waitFor(() => expect(dockProps.current!.layout).toMatchObject({
    sizes: [62, 38],
    children: [{ panels: [top] }, { sizes: [31, 69], children: [{ panels: [bottom] }, { panels: ['runs'] }] }],
  }));
  expect(screen.getByTestId(`probe-${first}`)).toBe(survivor);
});

async function openMergedChartActions(keep?: PanelWorkspaceProps['panels'][number]['keep']) {
  const user = userEvent.setup();
  function WorkspaceWithChart() {
    const [panels, setPanels] = useState(PANELS);
    return <PanelWorkspace {...BASE} panels={panels.map(panel => panel.id === 'selector' ? {
      ...panel, keep, onRemove: () => setPanels(current => current.filter(item => item.id !== panel.id)),
      render: () => <AnalysisChartFrame chartId="secondary" title="Secondary chart" unit="s" series={[]} xType="category" />,
    } : panel)} />;
  }
  render(shell(<WorkspaceWithChart />));
  await ready();
  const tab = screen.getByRole('tab', { name: '선택기' });
  const strip = within(tab.closest('.dv-tabs-and-actions-container')!);
  await strip.findByRole('button', { name: / 더보기$/ });
  act(() => { tab.focus(); });
  await user.keyboard('{Shift>}{F10}{/Shift}');
  const popup = await screen.findByRole('dialog', { name: / 더보기 메뉴$/ });
  const layoutActions = within(popup).getByRole('group', { name: '배치' });
  return { tab, user, layoutActions };
}

it.each(['위로 접기', '숨기기', '삭제'])('hands focus off when a secondary chart is removed with %s from merged More', async action => {
  const { tab, user, layoutActions } = await openMergedChartActions();
  const command = within(layoutActions).getByRole('button', { name: action });
  act(() => { command.focus(); });
  await user.keyboard('{Enter}');
  await waitFor(() => { expect(tab).not.toBeInTheDocument(); });
  if (action === '삭제') expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
  const target = action === '위로 접기'
    ? screen.getByRole('button', { name: '선택기' })
    : screen.getByRole('tab', { name: '추세' });
  await waitFor(() => { expect(target).toHaveFocus(); });
});

it('describes and blocks keyboard deletion of a kept chart in the merged layout actions', async () => {
  const reason = { ko: '다른 패널이 이 값을 유지하고 있습니다', en: 'Another panel holds this value' };
  const { tab, user, layoutActions } = await openMergedChartActions({ reason });
  const command = within(layoutActions).getByRole('button', { name: '삭제' });
  expect(command).toHaveAttribute('aria-disabled', 'true');
  expect(command).toHaveAccessibleDescription(reason.ko);
  act(() => { command.focus(); });
  await user.keyboard('{Enter}');
  expect(command).toHaveFocus();
  expect(tab).toBeInTheDocument();
});

// #3140: opening the drawer narrows the workspace and the engine rebuilds its groups, so the ⋯ that opened it is a new element on close.
it.each(['before', 'after'] as const)('returns focus to the rebuilt group ⋯ when the groups are rebuilt %s Escape closes panel settings', async order => {
  const user = userEvent.setup();
  const panel = { id: 'selector', source: { kind: 'declared', panel: 'selector' } as const, inputs: [], outputs: [] };
  const title = { ko: '선택기', en: 'Selector' };
  function WorkspaceWithSettings() {
    const { ref } = useDetailPanelSlotHost();
    const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
    return <>
      <PanelWorkspace {...BASE} panels={PANELS.map(item => item.id === panel.id ? { ...item, onOpenSettings: setOpener } : item)} />
      <aside ref={ref} />
      {opener && <PanelSettingsDrawer panel={panel} title={title} value={{ version: 1, instances: [panel] }}
        trigger={opener} selectionOf={() => null} onChange={vi.fn()} onClose={() => { setOpener(null); }} />}
    </>;
  }
  render(shell(<DetailPanelSlotProvider><WorkspaceWithSettings /></DetailPanelSlotProvider>));
  await ready();
  const menuOf = () => {
    const tab = screen.getByRole('tab', { name: title.ko });
    return within(tab.closest('.dv-tabs-and-actions-container')!).getByRole('button', { name: `${title.ko} 동작` });
  };
  const trigger = menuOf();
  await user.click(trigger);
  await user.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  const drawer = await screen.findByRole('dialog', { name: title.ko });
  await waitFor(() => { expect(drawer.contains(document.activeElement)).toBe(true); });
  observer.resize(600);
  if (order === 'before') observer.resize(1200);
  await user.keyboard('{Escape}');
  if (order === 'after') observer.resize(1200);
  expect(drawer).not.toBeInTheDocument();
  await waitFor(() => { expect(menuOf()).toHaveFocus(); });
  expect(menuOf()).not.toBe(trigger);
});

it('returns focus to the merged chart More trigger after closing panel settings with Escape', async () => {
  const user = userEvent.setup();
  const panel = { id: 'selector', source: { kind: 'declared', panel: 'selector' } as const, inputs: [], outputs: [] };
  const title = { ko: '선택기', en: 'Selector' };
  function WorkspaceWithSettings() {
    const { ref } = useDetailPanelSlotHost();
    const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
    return <>
      <PanelWorkspace {...BASE} panels={PANELS.map(item => item.id === panel.id ? {
        ...item, onOpenSettings: setOpener,
        render: () => <AnalysisChartFrame chartId="secondary" title="Secondary chart" unit="s" series={[]} xType="category" />,
      } : item)} />
      <aside ref={ref} />
      {opener && <PanelSettingsDrawer panel={panel} title={title} value={{ version: 1, instances: [panel] }}
        trigger={opener} selectionOf={() => null} onChange={vi.fn()} onClose={() => { setOpener(null); }} />}
    </>;
  }

  render(shell(<DetailPanelSlotProvider><WorkspaceWithSettings /></DetailPanelSlotProvider>));
  await ready();
  const tab = screen.getByRole('tab', { name: title.ko });
  const strip = within(tab.closest('.dv-tabs-and-actions-container')!);
  const trigger = await strip.findByRole('button', { name: / 더보기$/ });
  await user.click(trigger);
  const popup = await screen.findByRole('dialog', { name: / 더보기 메뉴$/ });
  await user.click(within(popup).getByRole('button', { name: '패널 설정' }));
  const drawer = await screen.findByRole('dialog', { name: title.ko });
  expect(popup).not.toBeInTheDocument();
  await waitFor(() => { expect(drawer.contains(document.activeElement)).toBe(true); });
  await user.keyboard('{Escape}');
  expect(drawer).not.toBeInTheDocument();
  await waitFor(() => { expect(trigger).toHaveFocus(); });
});
