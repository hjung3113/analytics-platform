import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { QueryView } from '../../StateView';
import { AnalysisLayout } from '../AnalysisLayout';
import { AnalysisChart } from '../../chart/AnalysisChart';
import { AnalysisChartFrame } from '../../chart/AnalysisChartFrame';
import { PlatformDataTable } from '../../table/PlatformDataTable';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';

vi.mock('../../chart/EChartImpl', () => ({ default: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} /> }));

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

const session = testSession(['platform:view'], { user: { id: 'user-a', name: 'a', title: { ko: 'a', en: 'a' } } });
const adapter = testAdapter({ session: () => session });

let width = 1200;
let callbacks: Set<() => void>;
let observed: Set<Element>;
let storage: Map<string, string>;
const key = 'platform:analysis-collapsed:home';
beforeEach(() => {
  width = 1200;
  callbacks = new Set();
  observed = new Set();
  storage = new Map();
  window.history.replaceState(null, '', '/');
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(element: Element) { observed.add(element); if (element.classList.contains('@container/analysis')) callbacks.add(this.callback); }
    unobserve() {}
    disconnect() { callbacks.delete(this.callback); }
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width, height: 600, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 600, toJSON() {},
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const chart = (title: string) => <AnalysisChartFrame chartId={title} title={title} series={[]} unit="min" />;
const table = <PlatformDataTable<{ id: string }> title="표" ariaLabel="표 목록" columns={[{ id: 'id', header: 'ID' }]} getRowId={row => row.id}
  preferenceKey="analysis-test" filterKey="all" loadPage={async () => ({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'c' })} />;
function mount(extraChart = false, layout = true, lang: 'ko' | 'en' = 'ko') {
  if (lang === 'en') storage.set('platform:lang', lang);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {layout ? <AnalysisLayout kpi={{ id: 'kpi', title: '요약', node: <p>KPI 내용</p> }}
      charts={[{ id: 'trend', title: '추세', node: <div aria-busy={false} className="relative">{chart('추세')}</div> },
        { id: 'dist', title: '분포', node: chart('분포') }, ...(extraChart ? [{ id: 'third', title: '세번째', node: chart('세번째') }] : [])]}
      breakdown={{ id: 'table', title: '표', node: table }} /> : <>{chart('추세')}{table}</>}
  </PlatformProvider></I18nProvider>);
}
function DelayedChart() {
  const [ready, setReady] = useState(false);
  useEffect(() => { let active = true; void Promise.resolve().then(() => { if (active) setReady(true); }); return () => { active = false; }; }, []);
  return ready ? chart('지연 차트') : <p>조회 중</p>;
}
const collapse = (title: string) => screen.getByRole('button', { name: `${title} 접기` });
const expand = (title: string) => screen.getByRole('button', { name: `${title} 펼치기` });
function setWidth(next: number) { act(() => { width = next; callbacks.forEach(callback => callback()); }); }

describe('AnalysisLayout', () => {
  function queryNode(outcome: 'loading' | 'error' | 'empty' | 'ok', refreshing = false) {
    const response: ApiResponse<string> | null = outcome === 'loading' ? null : { outcome, data: outcome === 'ok' ? 'value' : null, assessments: [], trust: null, correlationId: 'fixture' };
    return <QueryView query={{ missing: [], completedAt: null, status: outcome === 'loading' ? 'loading' : refreshing ? 'refreshing' : 'done', response, refetch: () => {} }} skeletonHeight={280}>{() => chart('상태 차트')}</QueryView>;
  }
  function mountNode(node: React.ReactNode, layout = true) {
    return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      {layout ? <AnalysisLayout charts={[{ id: 'state', title: '상태 차트', node }]} /> : node}
    </PlatformProvider></I18nProvider>);
  }

  it.each(['loading', 'error', 'empty'] as const)('collapses a chart during %s independently of its query body', outcome => {
    const { container } = mountNode(queryNode(outcome));
    expect(collapse('상태 차트')).toHaveAttribute('aria-expanded', 'true');
    expect(collapse('상태 차트').parentElement).toHaveAttribute('data-analysis-section', 'state');
    if (outcome === 'loading') {
      const loading = screen.getByRole('status');
      expect(loading).toHaveStyle({ minHeight: '280px' });
      expect(loading).toHaveClass('row-span-2');
      expect(loading).not.toHaveClass('contents');
      expect(getComputedStyle(loading).display).not.toBe('contents');
    } else expect(container.querySelector('[aria-busy]')).toHaveClass('row-span-2');
    fireEvent.click(collapse('상태 차트'));
    expect(expand('상태 차트')).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('[data-analysis-section="state"]')).toBeNull();
  });

  it('keeps one wrapper collapse control when a successful query becomes an error', () => {
    const view = (outcome: 'ok' | 'error') => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisLayout charts={[{ id: 'state', title: '상태 차트', node: queryNode(outcome) }]} />
    </PlatformProvider></I18nProvider>;
    const result = render(view('ok'));
    expect(screen.getAllByRole('button', { name: '상태 차트 접기' })).toHaveLength(1);
    result.rerender(view('error'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(collapse('상태 차트'));
    expect(expand('상태 차트')).toHaveFocus();
  });

  it('restores focus from saved collapse even when the expanded query is an error', () => {
    storage.set(key, '["state"]');
    mountNode(queryNode('error'));
    fireEvent.click(expand('상태 차트'));
    expect(collapse('상태 차트')).toHaveFocus();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('collapses ordinary ReactNode placeholders', () => {
    mountNode(<p>일반 자리표시</p>);
    fireEvent.click(collapse('상태 차트'));
    expect(screen.queryByText('일반 자리표시')).not.toBeInTheDocument();
  });

  it('gives successful chart queries subgrid rows and keeps refresh text inside the card', () => {
    const { container } = mountNode(queryNode('ok', true));
    expect(container.querySelector('[aria-busy]')).toHaveClass('relative', 'grid', 'row-span-2', 'grid-rows-subgrid');
    // A band over the card's bottom edge (#2381): never in the header row, so never over the chart toolbar.
    const status = screen.getByRole('status', { name: '같은 조건으로 갱신 중' });
    expect(status).toHaveClass('absolute', 'inset-x-0', 'bottom-0', 'pointer-events-none');
    expect(status.className).not.toMatch(/top-/);
    expect(screen.getByRole('region', { name: '상태 차트' }).querySelector('header')?.contains(status)).toBe(false);
    expect(screen.getByText('같은 조건으로 갱신 중')).not.toHaveClass('sr-only');
    expect(screen.getByRole('region', { name: '상태 차트' }).querySelector('header')).toHaveClass('pr-12');
  });

  it('places KPI refresh text in the band over the result bottom, not in the header row (#2381)', () => {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisLayout kpi={{ id: 'kpi', title: '요약', node: queryNode('ok', true) }} charts={[]} />
    </PlatformProvider></I18nProvider>);
    const status = screen.getByText('같은 조건으로 갱신 중').closest('[role="status"]');
    expect(status).toHaveClass('absolute', 'bottom-0');
    expect(status?.className).not.toMatch(/top-/);
    expect(screen.getByText('같은 조건으로 갱신 중')).not.toHaveClass('sr-only');
  });

  it('keeps standalone QueryView layout and refreshing placement unchanged', () => {
    const { container } = mountNode(queryNode('ok', true), false);
    expect(container.querySelector('[aria-busy]')).toHaveAttribute('class', 'relative');
    expect(screen.getByText('같은 조건으로 갱신 중').closest('[role="status"]')).toHaveClass('absolute', 'inset-x-0', 'bottom-0');
  });

  it('lays the previous-selection band over the chart without changing its tracks, preserving result subgrid rows and the mounted frame', () => {
    const view = (previous: boolean) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisLayout charts={[{ id: 'previous', title: '추세', node: <QueryView query={{ missing: [], completedAt: null, status: previous ? 'refreshing' : 'done', showingPrevious: previous,
        response: { outcome: 'ok', data: 'value', assessments: [], trust: null, correlationId: 'previous' }, refetch: vi.fn() }}>{() => chart('추세')}</QueryView> }]} />
    </PlatformProvider></I18nProvider>;
    const result = render(view(false));
    const frame = screen.getByRole('region', { name: '추세' });
    const wrapper = result.container.querySelector('[aria-busy]');
    const classes = wrapper?.className;
    expect(wrapper).toHaveClass('grid', 'row-span-2', 'grid-rows-subgrid');
    expect(wrapper).not.toHaveClass('pt-8');
    result.rerender(view(true));
    expect(screen.getByRole('region', { name: '추세' })).toBe(frame);
    expect(wrapper?.className).toBe(classes);
    expect(frame.parentElement).toHaveClass('row-span-2', 'grid', 'grid-rows-subgrid');
    const status = screen.getByRole('status', { name: '이전 선택의 결과 · 갱신 중' });
    expect(status.querySelector('.sr-only')).toBeNull();
    expect(status.parentElement).toBe(wrapper);
    expect(status).toHaveClass('absolute', 'inset-x-0', 'bottom-0', 'h-6');
    expect(frame.contains(status)).toBe(false);
    expect(frame.querySelector('header')).toHaveClass('pr-12');
    expect(result.container.querySelector('[data-query-stale-tint]')).toBeInTheDocument();
    result.rerender(view(false));
    expect(wrapper?.className).toBe(classes);
    expect(result.container.querySelector('[data-query-stale-tint]')).toBeNull();
  });

  it('measures its own width and gives paired charts shared header/body rows', () => {
    const { container } = mount();
    expect(observed.has(container.firstElementChild!)).toBe(true);
    const grid = container.querySelector('[data-analysis-chart-grid]')!;
    expect(grid).toHaveClass('grid-cols-2', 'items-stretch', 'gap-4');
    expect(container.querySelectorAll('[data-analysis-chart-head]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-analysis-chart-body]')).toHaveLength(2);
    setWidth(959);
    expect(grid).toHaveClass('grid-cols-1');
    setWidth(960);
    expect(grid).toHaveClass('grid-cols-2');
  });

  it('collapses, persists by menu, reflows and restores in original order with focus', () => {
    const { container } = mount();
    fireEvent.click(collapse('추세'));
    expect(screen.queryByRole('region', { name: '추세' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '접힌 항목' })).toBeInTheDocument();
    expect(expand('추세')).toHaveFocus();
    expect(storage.get('platform:analysis-collapsed:v1:user-a:home:trend')).toBe('true');
    expect(container.querySelector('[data-analysis-chart-grid]')).toHaveClass('grid-cols-1');
    fireEvent.click(expand('추세'));
    expect(collapse('추세')).toHaveFocus();
    expect([...container.querySelectorAll('[data-analysis-kind="chart"]')].map(node => node.getAttribute('data-analysis-section'))).toEqual(['trend', 'dist']);
    expect(screen.queryByRole('group', { name: '접힌 항목' })).not.toBeInTheDocument();
    expect(storage.get('platform:analysis-collapsed:v1:user-a:home:trend')).toBe('false');
  });

  it('spans the last odd chart and recomputes spans after collapsing', () => {
    const { container } = mount(true);
    expect(container.querySelector('[data-analysis-section="third"]')).toHaveClass('col-span-2');
    fireEvent.click(collapse('분포'));
    expect(container.querySelector('[data-analysis-section="third"]')).not.toHaveClass('col-span-2');
  });

  it('restores known stored ids, ignoring unknown ids and non-string entries', () => {
    storage.set(key, '["dist","gone",4]');
    mount();
    expect(expand('분포')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '분포' })).not.toBeInTheDocument();
    expect(screen.queryByText('gone')).not.toBeInTheDocument();
    fireEvent.click(collapse('요약'));
    expect(storage.get('platform:analysis-collapsed:v1:user-a:home:kpi')).toBe('true');
    expect(storage.get('platform:analysis-collapsed:v1:user-a:home:dist')).toBe('true');
  });

  it('collapses KPI and table separately and restores their collapse focus', async () => {
    mount();
    fireEvent.click(collapse('요약'));
    expect(expand('요약')).toHaveFocus();
    expect(screen.queryByText('KPI 내용')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '표 목록' }).firstElementChild).toHaveClass('pr-12');
    fireEvent.click(collapse('표'));
    expect(expand('표')).toHaveFocus();
    expect(screen.queryByRole('region', { name: '표 목록' })).not.toBeInTheDocument();
    fireEvent.click(expand('표'));
    await waitFor(() => expect(collapse('표')).toHaveFocus());
    fireEvent.click(expand('요약'));
    expect(collapse('요약')).toHaveFocus();
    expect(screen.getByText('KPI 내용')).toBeInTheDocument();
  });

  it('keeps working when storage reads and writes throw', () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
    mount();
    fireEvent.click(collapse('분포'));
    expect(expand('분포')).toHaveFocus();
    fireEvent.click(expand('분포'));
    expect(collapse('분포')).toHaveFocus();
  });

  it('defaults to expanded for malformed storage', () => {
    storage.set(key, '{broken');
    mount();
    expect(collapse('분포')).toBeInTheDocument();
  });

  it('uses English accessible names', () => {
    mount(false, true, 'en');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse 분포' }));
    expect(screen.getByRole('group', { name: 'Collapsed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand 분포' })).toHaveFocus();
  });

  it('restores focus when an expanded chart mounts after an asynchronous query', async () => {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisLayout charts={[{ id: 'delayed', title: '지연 차트', node: <DelayedChart /> }]} />
    </PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '지연 차트 접기' }));
    fireEvent.click(expand('지연 차트'));
    await waitFor(() => expect(collapse('지연 차트')).toHaveFocus());
  });

  it('adds no collapse actions or chart wrappers outside AnalysisLayout', () => {
    const { container } = mount(false, false);
    expect(screen.queryByRole('button', { name: /접기/ })).not.toBeInTheDocument();
    expect(container.querySelector('[data-analysis-chart-head]')).toBeNull();
    expect(container.querySelectorAll('.pr-12')).toHaveLength(0);
    expect(screen.getByRole('region', { name: '추세' }).firstElementChild?.tagName).toBe('HEADER');
  });
});


it('aligns AnalysisChart heatmap and donut head/body fragments in a chart section', async () => {
  const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisLayout charts={[
      { id: 'heat', title: 'Heat', node: <AnalysisChart chartId="heat" title="Heat" unit="ea" spec={{ kind: 'heatmap', xLabels: ['X'], yLabels: ['Y'], cells: [{ x: 'X', y: 'Y', value: 1 }] }} /> },
      { id: 'donut', title: 'Donut', node: <AnalysisChart chartId="donut" title="Donut" unit="ea" spec={{ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] }} /> },
    ]} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('img', { name: 'Heat' });
  expect(container.querySelectorAll('[data-analysis-chart]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-analysis-chart-head]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-analysis-chart-body]')).toHaveLength(2);
  for (const header of container.querySelectorAll('[data-analysis-chart-head] header')) expect(header.className).toContain('pr-12');
  fireEvent.click(screen.getByRole('button', { name: 'Heat 접기' }));
  expect(screen.queryByRole('img', { name: 'Heat' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Heat 펼치기' }));
  expect(await screen.findByRole('img', { name: 'Heat' })).toBeTruthy();
});

it('switches compact columns at every boundary on the same layout', () => {
  const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisLayout density="compact" charts={['A', 'B', 'C'].map(id => ({ id, title: id, node: chart(id) }))} />
  </PlatformProvider></I18nProvider>);
  const grid = container.querySelector('[data-analysis-chart-grid]');
  for (const [nextWidth, columns] of [[600, 1], [639, 1], [640, 2], [700, 2], [959, 2], [960, 3], [1000, 3], [1279, 3], [1280, 4], [1300, 4]] as const) {
    setWidth(nextWidth);
    expect(grid).toHaveAttribute('data-columns', String(columns));
    expect(grid).toHaveAttribute('data-two-columns', 'false');
    expect(grid).toHaveClass(`grid-cols-${columns}`);
    for (const span of ['col-span-2', 'col-span-full']) {
      expect(container.querySelector('[data-analysis-section="C"]')).not.toHaveClass(span);
    }
  }
});

it('exposes regular hooks and preserves the odd-last rule and lone-chart reflow', () => {
  const { container } = mount(true);
  const grid = container.querySelector('[data-analysis-chart-grid]');
  setWidth(959); expect(grid).toHaveAttribute('data-columns', '1'); expect(grid).toHaveAttribute('data-two-columns', 'false');
  setWidth(960); expect(grid).toHaveAttribute('data-columns', '2'); expect(grid).toHaveAttribute('data-two-columns', 'true');
  expect(container.querySelector('[data-analysis-section="third"]')).toHaveClass('col-span-2');
  fireEvent.click(collapse('분포'));
  fireEvent.click(collapse('세번째'));
  expect(grid).toHaveAttribute('data-columns', '1'); expect(grid).toHaveAttribute('data-two-columns', 'false');
});

it.each(['regular', 'compact'] as const)('spans explicit full charts in %s without reordering mixed sections', density => {
  const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisLayout density={density} kpi={{ id: 'kpi', title: 'KPI', node: <p>KPI</p> }}
      breakdown={{ id: 'breakdown', title: 'Breakdown', node: <p>Breakdown</p> }}
      charts={[
        { id: 'hero-first', title: 'Hero first', span: 'full', node: chart('Hero first') },
        { id: 'ordinary', title: 'Ordinary', node: chart('Ordinary') },
        { id: 'hero-middle', title: 'Hero middle', span: 'full', node: chart('Hero middle') },
        { id: 'ordinary-last', title: 'Ordinary last', node: chart('Ordinary last') },
      ]} />
  </PlatformProvider></I18nProvider>);
  for (const nextWidth of [600, 700, 1000, 1300]) {
    setWidth(nextWidth);
    for (const id of ['hero-first', 'hero-middle']) expect(container.querySelector(`[data-analysis-section="${id}"]`)).toHaveClass('col-span-full');
    expect([...container.querySelectorAll('[data-analysis-kind="chart"]')].map(el => el.getAttribute('data-analysis-section'))).toEqual(['hero-first', 'ordinary', 'hero-middle', 'ordinary-last']);
    expect(container.querySelector('[data-analysis-kind="kpi"]')?.parentElement).not.toHaveAttribute('data-analysis-chart-grid');
    expect(container.querySelector('[data-analysis-kind="breakdown"]')?.parentElement).not.toHaveAttribute('data-analysis-chart-grid');
  }
});

it('restores compact collapse focus, storage, order and column count', () => {
  const node = <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisLayout density="compact" charts={['A', 'B', 'C'].map(id => ({ id, title: id, node: chart(id) }))} />
  </PlatformProvider></I18nProvider>;
  const view = render(node); setWidth(1300);
  fireEvent.click(collapse('B')); expect(expand('B')).toHaveFocus();
  expect(storage.get('platform:analysis-collapsed:v1:user-a:home:B')).toBe('true');
  expect(view.container.querySelector('[data-analysis-chart-grid]')).toHaveAttribute('data-columns', '4');
  view.unmount();
  const restored = render(node); expect(screen.queryByRole('region', { name: 'B' })).toBeNull();
  fireEvent.click(expand('B')); expect(collapse('B')).toHaveFocus();
  expect(storage.get('platform:analysis-collapsed:v1:user-a:home:B')).toBe('false');
  expect([...restored.container.querySelectorAll('[data-analysis-kind="chart"]')].map(el => el.getAttribute('data-analysis-section'))).toEqual(['A', 'B', 'C']);
});

it('inherits compact content through layout context and keeps table and focused controls across density changes', async () => {
  const node = (density: 'regular' | 'compact') => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisLayout density={density} charts={[
      { id: 'kind', title: 'Kind', node: <AnalysisChart chartId="kind" title="Kind" description="Kind details" unit="ea" spec={{ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] }} /> },
      { id: 'frame', title: 'Frame', node: <AnalysisChartFrame chartId="frame" title="Frame" description="Frame details" unit="ea" series={[]} /> },
      { id: 'full', title: 'Full', span: 'full', node: <AnalysisChartFrame chartId="full" title="Full" description="Hero details" unit="ea" series={[]} /> },
    ]} />
  </PlatformProvider></I18nProvider>;
  const view = render(node('regular')); await screen.findByRole('img', { name: 'Kind' });
  const kindChart = screen.getByRole('region', { name: 'Kind' });
  const tableButton = within(kindChart).getByRole('button', { name: '표로 보기' }); fireEvent.click(tableButton); tableButton.focus();
  view.rerender(node('compact'));
  expect(tableButton).toHaveFocus(); expect(tableButton).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('table')).toBeVisible();
  expect(screen.getAllByRole('button', { name: '차트 설명' })).toHaveLength(2);
  expect(screen.getByText('Hero details')).toBeVisible();
});
