// @vitest-environment jsdom
// #4493 baseline: what main does today in the RCC drill panels. Rows R01–R05, R09 and R12 (evidence clear) of W-4493-DESIGN-2 §3.
// Geometry, row alignment and split ratios (50:50 vs 55:45, 38:62) are measured in apps/platform-e2e/tests/4493-baseline-hosts.spec.ts.
// R11 (enclosing-page gates and scope/revision remount) is not covered here because RccDrillPanels is mounted directly.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Workflow } from 'lucide-react';
import { contextCapabilities, groupId, menuPermission, spaceId } from '@ap/contracts';
import type { AnalysisChartFrameProps, AnalysisChartProps, ChartPoint } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { settleQueries, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { RCC_DRILL, RCC_FACET_KEYS } from '../../pageKeys';
import { comparisonUnits } from '../../prototype/comparisonUnits';
import { DAYS, EQUIPMENT, STRUCTURES, comparisonFor, type Step } from '../../prototype/timeCompareFixture';
import { RccDrillPanels } from '../RccDrillPanels';

// jsdom has no canvas. The two chart surfaces print what the menu declares as plain controls: one button per point or
// cell that runs the activation ONLY on the gesture event the menu declared (`click` vs `dblclick`), disabled where the
// menu says a point is not selectable or its value is null. Everything else (workspace, tree, filter bar, table) is the real SDK.
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  function ChartFrame({ chartId, series, pointActivation, isPointSelectable, toolbarStart, horizontal }: AnalysisChartFrameProps) {
    const marks = horizontal?.categoryValueMarks;
    return <div data-chart={chartId} data-activation-on={pointActivation?.on}
      data-value-marks={marks ? JSON.stringify({ label: marks.label, byCategory: [...marks.byCategory] }) : undefined}>
      {toolbarStart}{series.flatMap(item => item.points.map(([x, value]) => {
        const point: ChartPoint = { x: String(x), seriesId: item.id, value: value === null ? null : Number(value) };
        const selectable = value !== null && (!isPointSelectable || isPointSelectable(point));
        return <button key={`${item.id}:${String(x)}`} data-point={`${chartId}|${item.id}|${String(x)}`} data-value={value === null ? 'null' : String(value)}
          disabled={!pointActivation || !selectable}
          onClick={() => { if (pointActivation?.on === 'click') pointActivation.onActivate(point); }}
          onDoubleClick={() => { if (pointActivation?.on === 'dblclick') pointActivation.onActivate(point); }}>activate {chartId} {item.id} {String(x)}</button>;
      }))}</div>;
  }
  function Chart({ chartId, spec }: AnalysisChartProps) {
    if (spec.kind !== 'heatmap') return <div data-chart={chartId} />;
    return <div data-chart={chartId} data-activation-on={spec.cellActivation?.on}>
      <span data-scale-pivot={spec.scale?.type === 'diverging' ? String(spec.scale.pivot) : undefined}>{spec.scale?.type === 'diverging' ? spec.scale.pivotLabel : ''}</span>
      {spec.cells.map(cell => <button key={`${cell.x}|${cell.y}`} data-cell={`${chartId}|${cell.x}|${cell.y}`} data-value={cell.value === null ? 'null' : String(cell.value)}
        onClick={() => { if (spec.cellActivation?.on === 'click') spec.cellActivation.onActivate(cell.x, cell.y); }}
        onDoubleClick={() => { if (spec.cellActivation?.on === 'dblclick') spec.cellActivation.onActivate(cell.x, cell.y); }}>cell {chartId} {cell.x} {cell.y}</button>)}
      <output data-selected-cell={spec.selectedCell ? '' : undefined}>{spec.selectedCell?.label}</output>
    </div>;
  }
  return { ...actual, AnalysisChartFrame: ChartFrame, AnalysisChart: Chart };
});

const analytics = menuPermission('analytics:view');
const drillKeys = RCC_DRILL.levels.map(level => level.key);
const facetKeys = Object.values(RCC_FACET_KEYS);
// The RCC manifest enables its page keys only in the mock development assembly; this menu declares the same keys for the test host.
const rccMenu = testMenu({
  id: 'rcc', path: '/rcc', group: groupId('rcc'), label: { ko: 'RCC', en: 'RCC' }, permission: analytics, requiresScope: true,
  pageType: 'analysis', icon: Workflow,
  context: contextCapabilities({ time: 'apply', roomNames: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' }),
  query: { mode: 'apply' },
  pageKeys: ['mode', ...facetKeys, 'structure', 'baseline', ...drillKeys, ...RCC_DRILL.resetKeys],
  contextResetKeys: [...drillKeys, 'structure', 'baseline', ...RCC_DRILL.resetKeys],
  drill: RCC_DRILL,
});
const registry = createRegistry({
  permissions: [analytics], spaces: [testSpace({ homeMenuId: 'rcc' })],
  groups: [{ id: groupId('rcc'), label: { ko: 'RCC', en: 'RCC' }, icon: Workflow, space: spaceId('mars') }],
  menus: [rccMenu],
});

const units = comparisonUnits('combined', {});
const unit = units[0]!;
const DAYS_SHOWN = DAYS.slice(-3);
const RESET_DRILL = Object.fromEntries([...drillKeys, ...RCC_DRILL.resetKeys].map(key => [key, null]));
type Mount = { usage?: typeof unit.usages[number]; step?: Step; depth: number; equipment?: string | null; structure?: 'A' | 'B'; baseline?: string | null; days?: readonly string[]; targetCount?: number; page?: Record<string, string | null> };
let host: HTMLDivElement;
let root: Root;
let pushes: unknown[][];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no geometry: every observed element reports 1200 × 700 so the Stack rows can be measured.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], null as unknown as ResizeObserver); }
    disconnect() {}
    unobserve() {}
  });
  vi.stubGlobal('localStorage', memory());
  HTMLElement.prototype.scrollIntoView = () => {};
  window.history.replaceState(null, '', '/mars/rcc?v=1&scopeId=MEM&from=2026-09-19T00:00:00&to=2026-09-25T00:00:00');
  pushes = [];
  const push = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, 'pushState').mockImplementation((...args: Parameters<typeof window.history.pushState>) => { pushes.push(args); return push(...args); });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear(), key: (i: number) => [...values.keys()][i] ?? null, get length() { return values.size; } };
}

async function mount({ usage, step, depth, equipment = 'EQ001', structure = 'A', baseline = null, days = DAYS_SHOWN, targetCount = EQUIPMENT.length, page = {} }: Mount) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(page)) url.searchParams.set(key, value ?? '');
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
    <RccDrillPanels units={units} unit={unit} usage={usage} step={step} targets={EQUIPMENT} days={days} structure={structure}
      counts={{ A: 9, B: 3 }} baseline={baseline} equipment={equipment} depth={depth} resetDrill={RESET_DRILL} targetCount={targetCount} />
  </PlatformProvider></I18nProvider>));
  await settleQueries();
  await vi.waitFor(() => expect(panelIds().length).toBeGreaterThan(0));
}
const slot = (id: string) => host.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const panelIds = () => [...host.querySelectorAll<HTMLElement>('[data-dock-panel]')].map(node => node.getAttribute('data-dock-panel'));
const tabNames = () => [...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent);
const groups = () => [...host.querySelectorAll('.dv-groupview')].map(group => [...group.querySelectorAll('[role="tab"]')].map(tab => tab.textContent));
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const point = (chart: string, series: string, x: string) => host.querySelector<HTMLButtonElement>(`[data-point="${chart}|${series}|${x}"]`);
const cell = (chart: string, x: string, y: string) => host.querySelector<HTMLButtonElement>(`[data-cell="${chart}|${x}|${y}"]`);
async function click(element: HTMLElement | null) {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
}
async function dblclick(element: HTMLElement | null) {
  expect(element).not.toBeNull();
  await act(async () => { element!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
}
const usageOf = unit.usages[0]!;
const stepA = STRUCTURES.A[2]!;
const stepB = STRUCTURES.A[3]!;

describe('R02 RCC ordered stages', () => {
  it('R02 depth 0: tree and primary L1 totals tab groups without step evidence', async () => {
    await mount({ depth: 0 });
    expect(host.querySelector('[data-panel-workspace]')!.getAttribute('data-workspace-mode')).toBe('stack');
    expect(panelIds()).toEqual(['tree', 'totals']);
    expect(tabNames()).toEqual(['비교 묶음', '설비별 L1 총시간']);
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['totals']);
    expect(groups()).toEqual([['비교 묶음'], ['설비별 L1 총시간']]);
    expect(host.querySelector('[data-testid="rcc-step-evidence"]')).toBeNull();
  });

  it('R02 depth 1: Layer times and previous totals tab groups; Stack→Fit switch and «기본 배치» preserve tabs and primary', async () => {
    await mount({ depth: 1 });
    expect(panelIds()).toEqual(['tree', 'layers', 'totals']);
    expect(tabNames()).toEqual(['Layer', '설비별 Layer 시간', '이전 단계 · 설비별 L1 총시간']);
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['layers']);
    expect(groups()).toEqual([['Layer'], ['설비별 Layer 시간'], ['이전 단계 · 설비별 L1 총시간']]);
    const modeMenu = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent) === '높이 방식')!;
    await act(async () => { modeMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent === '화면 맞춤')!.click(); });
    await vi.waitFor(() => expect(host.querySelector('[data-panel-workspace]')!.getAttribute('data-workspace-mode')).toBe('fit'));
    expect(groups()).toEqual([['Layer'], ['설비별 Layer 시간'], ['이전 단계 · 설비별 L1 총시간']]);
    const treeSep = () => {
      const matches = [...host.querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="vertical"]')].filter(sep =>
        (sep.getAttribute('aria-controls') ?? '').split(/\s+/).some(id => id.endsWith('-panel-tree')));
      expect(matches).toHaveLength(1);
      return matches[0]!;
    };
    const originalTreeWidth = treeSep().getAttribute('aria-valuenow');
    expect(originalTreeWidth).not.toBeNull();
    await act(async () => { treeSep().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    await vi.waitFor(() => expect(treeSep().getAttribute('aria-valuenow')).not.toBe(originalTreeWidth));
    const reset = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent) === '기본 배치')!;
    await act(async () => reset.click());
    await vi.waitFor(() => expect(treeSep().getAttribute('aria-valuenow')).toBe(originalTreeWidth));
    expect(groups()).toEqual([['Layer'], ['설비별 Layer 시간'], ['이전 단계 · 설비별 L1 총시간']]);
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['layers']);
  });

  it('R02 depth 2: Step bars, Step × equipment matrix and previous Layer times tab groups without step evidence', async () => {
    await mount({ depth: 2, usage: usageOf });
    expect(panelIds()).toEqual(['tree', 'steps', 'matrix', 'layers']);
    expect(tabNames()).toEqual(['Step', '설비별 Step 시간', 'Step × 설비', '이전 단계 · 설비별 Layer 시간']);
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['steps']);
    expect(groups()).toEqual([['Step'], ['설비별 Step 시간'], ['Step × 설비'], ['이전 단계 · 설비별 Layer 시간']]);
    expect(host.querySelector('[data-testid="rcc-step-evidence"]')).toBeNull();
  });

  it('R02 depth 3: with a Step chosen the evidence section replaces the previous-level chart; the Step bars are the previous-level view', async () => {
    await mount({ depth: 3, usage: usageOf, step: stepA });
    expect(panelIds()).toEqual(['tree', 'steps', 'matrix']);
    expect(tabNames()).toEqual(['Step', '이전 단계 · 설비별 Step 시간', 'Step × 설비']);
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['steps']);
    const evidence = host.querySelector('[data-testid="rcc-step-evidence"]')!;
    expect(evidence).not.toBeNull();
    expect(evidence.getAttribute('aria-label')).toContain(`Step ${stepA.no}`);
    expect([...host.querySelectorAll('[role="treeitem"][aria-current="true"]')].map(node => node.textContent)).toEqual([expect.stringContaining(`Seq ${stepA.seq}`)]);
  });
});

describe('R03 RCC drilling from the current charts', () => {
  it('R03 a double-click (not click) on the current L1 total writes unit and equipment; held rows cannot drill', async () => {
    await mount({ depth: 0 });
    expect(point('rcc-totals', 'l1-total', 'EQ001')!.disabled).toBe(false);
    expect(point('rcc-totals', 'l1-total', 'EQ010')!.disabled).toBe(true);
    // Held rows keep their total in a separate legend-only series that can never be selected.
    expect(point('rcc-totals', 'l1-held', 'EQ010')!.disabled).toBe(true);
    const bar = point('rcc-totals', 'l1-total', 'EQ002');
    const pushesBefore = pushes.length;
    await click(bar);
    expect(pushes.length).toBe(pushesBefore);
    expect(param('unit')).toBeNull();
    await dblclick(bar);
    expect(param('unit')).toBe(unit.id);
    expect(param('equipment')).toBe('EQ002');
    expect(pushes.length).toBe(pushesBefore + 1);
    const push = pushes.at(-1)!;
    expect(push[2]).toContain('unit=');
  });

  it('R03 a double-click (not click) on a current Layer bar writes layer and equipment; the previous-level totals chart offers no activation', async () => {
    await mount({ depth: 1 });
    const previous = host.querySelector('[data-dock-panel="totals"] [data-chart="rcc-totals"]')!;
    expect(previous.querySelectorAll('button:not([disabled])').length).toBe(0);
    const firstLayer = usageOf.id;
    const heldLayer = host.querySelector<HTMLButtonElement>(`[data-dock-panel="layers"] [data-point="rcc-layers|${firstLayer}|EQ010"]`);
    expect(heldLayer!.disabled).toBe(true);
    const bar = host.querySelector<HTMLButtonElement>(`[data-dock-panel="layers"] [data-point="rcc-layers|${firstLayer}|EQ001"]`);
    expect(bar!.disabled).toBe(false);
    const pushesBefore = pushes.length;
    await click(bar);
    expect(pushes.length).toBe(pushesBefore);
    expect(param('layer')).toBeNull();
    await dblclick(bar);
    expect(param('layer')).toBe(firstLayer);
    expect(param('equipment')).toBe('EQ001');
    expect(pushes.length).toBe(pushesBefore + 1);
  });

  it('R03 at depth 2 the previous-level Layer chart offers no activation', async () => {
    await mount({ depth: 2, usage: usageOf });
    const previousLayer = host.querySelector('[data-dock-panel="layers"] [data-chart="rcc-layers"]')!;
    expect(previousLayer.getAttribute('data-activation-on')).toBeNull();
    expect(previousLayer.querySelectorAll('button:not([disabled])').length).toBe(0);
  });
});

describe('R04 RCC Step drilling', () => {
  it('R04 Step bar declares dblclick and heatmap cell declares click to choose Step and equipment; held column is blocked in both', async () => {
    await mount({ depth: 2, usage: usageOf });
    const stepId = stepA.id;
    const otherStepId = stepB.id;
    expect(otherStepId).not.toBe(stepId);
    const bar = host.querySelector<HTMLButtonElement>(`[data-dock-panel="steps"] [data-point="rcc-steps|${stepId}|EQ003"]`)!;
    expect(bar.disabled).toBe(false);
    const pushesBefore = pushes.length;
    await click(bar);
    expect(pushes.length).toBe(pushesBefore);
    expect(param('step')).toBeNull();
    await dblclick(bar);
    expect(param('step')).toBe(stepId);
    expect(param('equipment')).toBe('EQ003');
    const pushesAfterBar = pushes.length;
    expect(pushesAfterBar).toBe(pushesBefore + 1);
    // Held equipment: the bar is disabled and the cell click does nothing.
    const heldBar = host.querySelector<HTMLButtonElement>(`[data-dock-panel="steps"] [data-point="rcc-steps|${stepId}|EQ010"]`)!;
    expect(heldBar.disabled).toBe(true);
    const heldCell = cell('rcc-step-matrix', '010', stepLabel(stepA));
    expect(heldCell!.dataset.value).toBe('null');
    await click(heldCell);
    expect(pushes.length).toBe(pushesAfterBar);
    expect(param('equipment')).toBe('EQ003');
    // The mock runs cellActivation only on the declared event, so dispatching an isolated dblclick checks that the declaration is `click`.
    // Target a different eligible Step (stepB) and a different equipment (EQ004) so both URL keys must change in one push.
    const eligibleCell = cell('rcc-step-matrix', '004', stepLabel(stepB));
    await dblclick(eligibleCell);
    expect(pushes.length).toBe(pushesAfterBar);
    expect(param('step')).toBe(stepId);
    expect(param('equipment')).toBe('EQ003');
    await click(eligibleCell);
    expect(param('step')).toBe(otherStepId);
    expect(param('equipment')).toBe('EQ004');
    expect(pushes.length).toBe(pushesAfterBar + 1);
  });

  it('R04 with a Step chosen, an eligible equipment focus marks its cell in the matrix; a held equipment marks nothing', async () => {
    await mount({ depth: 3, usage: usageOf, step: stepA, equipment: 'EQ002' });
    expect(host.querySelector('output[data-selected-cell]')!.textContent).toBe('Step 20 / Seq 3 · EQ002');
    await click(cell('rcc-step-matrix', '004', stepLabel(stepA)));
    expect(param('step')).toBe(stepA.id);
    expect(param('equipment')).toBe('EQ004');
    await act(async () => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await mount({ depth: 3, usage: usageOf, step: stepA, equipment: 'EQ010' });
    expect(host.querySelector('output[data-selected-cell]')).toBeNull();
  });
});
function stepLabel(step: Step) {
  return `Step ${step.no} / Seq ${step.seq}`;
}

describe('R05 RCC tree and structure', () => {
  it('R05 the Step tree writes the Step and keeps the eligible equipment focus; held equipment is cleared', async () => {
    await mount({ depth: 2, usage: usageOf, equipment: 'EQ005' });
    const row = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(node => node.textContent?.includes(`Seq ${STRUCTURES.A[5]!.seq}`))!;
    await act(async () => { row.focus(); (row.querySelector('span.cursor-pointer') as HTMLElement).click(); });
    expect(param('step')).toBe(STRUCTURES.A[5]!.id);
    expect(param('equipment')).toBe('EQ005');
    await act(async () => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await mount({ depth: 2, usage: usageOf, equipment: 'EQ010', page: { unit: unit.id, layer: usageOf.id, equipment: 'EQ010' } });
    const nextRow = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(node => node.textContent?.includes(`Seq ${STRUCTURES.A[5]!.seq}`))!;
    await act(async () => { nextRow.focus(); (nextRow.querySelector('span.cursor-pointer') as HTMLElement).click(); });
    expect(param('step')).toBe(STRUCTURES.A[5]!.id);
    expect(param('equipment')).toBeNull();
  });

});

describe('R09 RCC header facts stay independent of the layout', () => {
  it('R09 period, partial count, held list, actual-total mark, baseline label and scale are the same at depth 0 and depth 3', async () => {
    await mount({ depth: 0, targetCount: EQUIPMENT.length + 2, days: DAYS_SHOWN });
    const header = () => host.querySelector('[data-testid="rcc-held"]')!.parentElement!;
    const facts = () => header().textContent;
    expect(facts()).toContain('일별 값 평균(3일)');
    expect(facts()).toContain(`합성 자료 ${EQUIPMENT.length} / 조회 대상 ${EQUIPMENT.length + 2}대`);
    expect(facts()).toContain('비교 보류 EQ010, EQ011, EQ012');
    expect(host.textContent).toMatch(/비교 기준\s*비교 묶음 중앙값/);
    const header0 = facts();
    await act(async () => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await mount({ depth: 3, usage: usageOf, step: stepA, baseline: 'EQ003', targetCount: EQUIPMENT.length + 2, days: DAYS_SHOWN });
    expect(facts()).toBe(header0.replace('비교 묶음 중앙값', 'EQ003'));
    expect(host.textContent).toMatch(/비교 기준\s*EQ003/);
    expect(slot('steps')!.textContent).toContain('실제 L1 총시간');
    const expectedComparison = comparisonFor(DAYS_SHOWN, 'A', 'EQ003', usageOf, EQUIPMENT);
    const marks3 = JSON.parse(host.querySelector('[data-chart="rcc-steps"]')!.getAttribute('data-value-marks')!) as { label: string; byCategory: [string, number | null][] };
    const markMap3 = new Map(marks3.byCategory);
    expect(marks3.label).toBe('실제 L1 총시간');
    expect(markMap3.get('EQ001')).toBe(expectedComparison.equipment.find(item => item.id === 'EQ001')!.total);
    expect(markMap3.get('EQ010')).toBeNull();
    expect(host.querySelector('[data-chart="rcc-step-matrix"] [data-scale-pivot]')!.textContent).toBe('기준과 같음');
    expect(host.querySelector('[data-chart="rcc-step-matrix"] [data-scale-pivot]')!.getAttribute('data-scale-pivot')).toBe('0');
    expect(slot('steps')!.textContent).not.toContain('비교 묶음 중앙값');
  });

  it('R09 actual-total mark and scale pivot match between depth 2 and depth 3; single-day, complete targets and zero held omit extra labels', async () => {
    await mount({ depth: 2, usage: usageOf, baseline: 'EQ003', days: [DAYS_SHOWN[0]!], targetCount: EQUIPMENT.length });
    expect(host.textContent).toContain('일별 평균 소요시간');
    expect(host.textContent).not.toContain('일별 값 평균(');
    expect(host.textContent).not.toContain('합성 자료 ');
    expect(slot('steps')!.textContent).toContain('실제 L1 총시간');
    const expected2 = comparisonFor([DAYS_SHOWN[0]!], 'A', 'EQ003', usageOf, EQUIPMENT);
    const marks2 = JSON.parse(host.querySelector('[data-chart="rcc-steps"]')!.getAttribute('data-value-marks')!) as { label: string; byCategory: [string, number | null][] };
    const markMap2 = new Map(marks2.byCategory);
    expect(marks2.label).toBe('실제 L1 총시간');
    expect(markMap2.get('EQ001')).toBe(expected2.equipment.find(item => item.id === 'EQ001')!.total);
    expect(markMap2.get('EQ010')).toBeNull();
    expect(host.querySelector('[data-chart="rcc-step-matrix"] [data-scale-pivot]')!.textContent).toBe('기준과 같음');
    expect(host.querySelector('[data-chart="rcc-step-matrix"] [data-scale-pivot]')!.getAttribute('data-scale-pivot')).toBe('0');
    await act(async () => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const eligibleOnly = EQUIPMENT.filter(item => item.structure === 'A');
    const session = testSession(['analytics:view']);
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
      <RccDrillPanels units={units} unit={unit} usage={usageOf} step={stepA} targets={eligibleOnly} days={[DAYS_SHOWN[0]!]} structure="A"
        counts={{ A: eligibleOnly.length, B: 0 }} baseline="EQ003" equipment="EQ001" depth={3} resetDrill={RESET_DRILL} targetCount={eligibleOnly.length} />
    </PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(panelIds().length).toBeGreaterThan(0));
    expect(host.querySelector('[data-testid="rcc-held"]')).toBeNull();
    expect(slot('steps')!.textContent).toContain('실제 L1 총시간');
    expect(host.querySelector('[data-chart="rcc-step-matrix"] [data-scale-pivot]')!.textContent).toBe('기준과 같음');
  });
});

describe('R05 RCC structure and baseline', () => {
  it('R05 the baseline choices list the eligible equipment only; changing the structure clears the drill and the baseline', async () => {
    await mount({ depth: 3, usage: usageOf, step: stepA, equipment: 'EQ002', baseline: 'EQ003',
      page: { unit: unit.id, layer: usageOf.id, step: stepA.id, equipment: 'EQ002', structure: 'A', baseline: 'EQ003' } });
    const trigger = await vi.waitFor(() => {
      const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('구성 유형'));
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => trigger.click());
    const baseline = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-testid="rcc-baseline"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(baseline.textContent).toBe('EQ003');
    await act(async () => baseline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const baselineOptions = await vi.waitFor(() => {
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(node => node.textContent);
      expect(options.length).toBeGreaterThan(0);
      return options;
    });
    expect(baselineOptions).toEqual(['비교 묶음 중앙값', ...EQUIPMENT.filter(item => item.structure === 'A').map(item => item.id)]);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    const structureControl = document.querySelector<HTMLElement>('[data-testid="rcc-structure"]')!;
    expect(structureControl.textContent).toContain('A · 9대');
    await act(async () => structureControl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const option = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent === 'B · 3대');
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => option.click());
    expect(param('structure')).toBe('B');
    expect(param('baseline')).toBeNull();
    for (const key of [...drillKeys, 'equipment']) expect(param(key), key).toBeNull();
  });
});

describe('R01 RCC per-depth workspace', () => {
  async function hide(tabName: string) {
    const trigger = await vi.waitFor(() => {
      const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === `${tabName} 동작`);
      expect(found, tabName).toBeDefined();
      return found!;
    });
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const item = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(node => node.textContent === '숨기기');
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => item.click());
    await vi.waitFor(() => expect(slot(tabName)).toBeNull());
  }
  async function remount(next: Mount) {
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await mount(next);
  }
  it('R01 the tree hidden at depth 0 is still shown at depth 1 and hidden again on return; the primary chart offers no hide', async () => {
    await mount({ depth: 0 });
    // The primary chart is protected: its tab menu has no hide command.
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === '설비별 L1 총시간 동작')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect([...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].some(node => node.textContent === '숨기기')).toBe(false);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    await hide('비교 묶음');
    expect(panelIds()).toEqual(['totals']);
    await remount({ depth: 1 });
    expect(panelIds()).toEqual(['tree', 'layers', 'totals']);
    expect(tabNames()).toContain('이전 단계 · 설비별 L1 총시간');
    await remount({ depth: 0 });
    expect(panelIds()).toEqual(['totals']);
    await vi.waitFor(() => expect([...host.querySelectorAll('[data-panel-workspace] button')].some(button => (button.getAttribute('aria-label') ?? button.textContent ?? '').includes('숨긴 패널 1'))).toBe(true));
  });
});

describe('R12 RCC evidence focus', () => {
  it('R12 모든 비교 설비 in the evidence writes the equipment key alone as null', async () => {
    await mount({ depth: 3, usage: usageOf, step: stepA, equipment: 'EQ002', page: { unit: unit.id, layer: usageOf.id, step: stepA.id, equipment: 'EQ002' } });
    const writes = pushes.length;
    const evidence = host.querySelector<HTMLElement>('[data-testid="rcc-step-evidence"]')!;
    expect(evidence.textContent).toContain('설비 초점 EQ002');
    const showAll = [...evidence.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '모든 비교 설비')!;
    expect(showAll).toBeDefined();
    await act(async () => showAll.click());
    expect(param('equipment')).toBeNull();
    expect(pushes.length).toBe(writes + 1);
    const next = new URL(String(pushes.at(-1)![2]), window.location.origin).searchParams;
    expect([...next.keys()]).toEqual(['v', 'scopeId', 'from', 'to', 'unit', 'layer', 'step']);
    expect(next.get('step')).toBe(stepA.id);
  });
});

describe('RCC collapsed comparison option bar', () => {
  it('the comparison option bar starts collapsed and shows structure and baseline summaries', async () => {
    await mount({ depth: 0, structure: 'A', baseline: 'EQ003' });
    expect(document.querySelector('[data-testid="rcc-structure"]')).toBeNull();
    expect(document.querySelector('[data-testid="rcc-baseline"]')).toBeNull();
    expect(host.textContent).toMatch(/구성 유형\s*A · 9대/);
    expect(host.textContent).toMatch(/비교 기준\s*EQ003/);
  });
});
