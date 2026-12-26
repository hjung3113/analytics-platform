import { frameOverrides } from '../__fixtures__/frameOverrides';
import { Suspense, use, type ReactElement } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDateTime, groupId, spaceId, type AnnotationInput, type ApiResponse, type AnnotationRef, type ChartAnnotation, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
import { PaneScreenProvider } from '@ap/kernel/host';
import userEvent from '@testing-library/user-event';
import { AnalysisSectionContext } from '../../archetypes/AnalysisSectionContext';
import { TransientOverlayScope } from '@ap/ui';
import { InWorkspacePanelProvider, QueryPanelContentContext } from '../../workspace/panelContext';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { assignNoteLevels } from '../annotationLayout';
import { chartChunk } from '../engineChunk';
import { useAnnotationEditor } from '../useAnnotationEditor';
import type { EChartProps } from '../EChart';
import { memoryStorage, noContext, settleQueries, testAdapter, testSession, testSpace , useToastsForTest } from '@ap/kernel/testing';
import { itemAt } from '../../itemAt';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));
// Wraps the overlap pass so a test can count how often the frame recomputes it (#399 F4).
vi.mock('../annotationLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../annotationLayout')>();
  return { ...actual, assignNoteLevels: vi.fn(actual.assignNoteLevels) };
});

type CapturedSeries = {
  id?: string;
  type?: string;
  lineStyle?: { color?: string; type?: string | number[] };
  itemStyle?: { color?: string };
  markLine?: { lineStyle?: { color?: string }; label?: { color?: string; position?: string } };
  markArea?: { data?: [{ name?: string; label?: { position?: string; show?: boolean } }, unknown][] };
};
let plottedSeries: CapturedSeries[] = [];
/** The props the frame last gave the plot, so a test can play the instance's ready and resize reports. */
let plotProps: EChartProps | null = null;
let plottedBrush: { brushStyle?: { color?: string; borderColor?: string } } | undefined;
/** Per-test Brush coordRange. Null keeps the historical whole-series range so existing tests stay put. */
let brushRangeOverride: [number, number] | null = null;
const defaultBrushRange = (): [number, number] => [parseDateTime('2026-09-01T00:00:00', 'x').getTime(), parseDateTime('2026-09-02T00:00:00', 'x').getTime()];
const atMs = (value: string) => parseDateTime(value, 'x').getTime();

const invalidChartSeries = (): ChartSeries => ({
  id: 'invalid',
  name: 'Invalid',
  // @ts-expect-error ChartSeries colours must be names from the public theme contract.
  color: 'not-a-token',
  points: [],
});
void invalidChartSeries;

/** Stand-in plot: one button plays a Brush selection over the whole series. */
function FakePlot(props: EChartProps): ReactElement {
  plotProps = props;
  plottedSeries = (props.option as unknown as { series?: CapturedSeries[] }).series ?? [];
  plottedBrush = (props.option as unknown as { brush?: { brushStyle?: { borderColor?: string } } }).brush;
  const range = brushRangeOverride ?? defaultBrushRange();
  return <div role="img" aria-label={props.ariaLabel}>
    <button type="button" onClick={() => props.onEvents?.brushEnd?.({ areas: [{ coordRange: range }] }, { dispatchAction: () => {} } as never)}>fake-brush</button>
  </div>;
}

const off = { export: false, savedView: false, annotate: false, compare: false };
const on = { export: true, savedView: false, annotate: true, compare: true };
const registryWith = (features: typeof off) => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features, pageKeys: [] }],
});

const envelope = { data: null, assessments: [], trust: null, correlationId: 'fixture' };
function none_<T>(outcome: 'empty' | 'forbidden'): ApiResponse<T> { return { ...envelope, outcome }; }
function fixture() {
  const session = testSession(['platform:view', 'analytics:view']);
  const rows: ChartAnnotation[] = [];
  const list = vi.fn(async (ref: AnnotationRef): Promise<ApiResponse<{ items: readonly ChartAnnotation[] }>> => {
    const items = rows.filter(r => r.chartId === ref.chartId && r.scopeId === ref.scopeId);
    return items.length ? { ...envelope, outcome: 'ok', data: { items } } : none_('empty');
  });
  const save = vi.fn(async (input: AnnotationInput): Promise<ApiResponse<ChartAnnotation>> => {
    const row: ChartAnnotation = { id: `a${rows.length + 1}`, chartId: input.chartId, scopeId: input.scopeId as string, from: input.from, to: input.to, text: input.text, at: '2026-09-29T10:00', mine: true };
    rows.push(row);
    return { ...envelope, outcome: 'ok', data: row };
  });
  const del = vi.fn(async (ref: AnnotationRef & { id: string }): Promise<ApiResponse<{ id: string }>> => {
    const index = rows.findIndex(r => r.id === ref.id);
    if (index < 0) return none_('empty');
    rows.splice(index, 1);
    return { ...envelope, outcome: 'ok', data: { id: ref.id } };
  });
  const adapter = testAdapter({
    session: () => session,
    getEntity: async () => none_('empty'),
    listAnnotations: list,
    saveAnnotation: save,
    deleteAnnotation: del,
  });
  return { adapter, rows, list, save, del };
}

const series: ChartSeries[] = [{ id: 's1', name: 'S1', color: 'chart-blue', points: [['2026-09-01T00:00:00', 1], ['2026-09-02T00:00:00', 2]] }];
const compareSeries: ChartSeries[] = [{ id: 's2', name: 'S2', color: 'chart-series-3', points: itemAt(series, 0).points }];

function ToastProbe() {
  const toasts = useToastsForTest();
  return <output aria-label="토스트">{toasts.map(t => <span key={t.id}>{t.text}</span>)}</output>;
}
function SwitchRooms() {
  const { setGlobal } = usePlatform();
  return <button type="button" onClick={() => setGlobal({ roomNames: ['PHOTO'] })}>to-photo</button>;
}
function SwitchScope() {
  const { setGlobal } = usePlatform();
  return <button type="button" onClick={() => setGlobal({ scopeId: 'FDRY' })}>to-fdry</button>;
}
function mount(
  adapter: PlatformAdapter,
  features: typeof off,
  url = '/?v=1&scopeId=MEM',
  chart: { series?: ChartSeries[]; compareSeries?: ChartSeries[]; markLines?: { y: number; label: string }[]; size?: 'fill'; valueFormat?: (value: number) => string; frame?: Partial<AnalysisChartFrameProps> } = {},
) {
  window.history.replaceState(null, '', url);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registryWith(features)}>
    <SwitchScope />
    <SwitchRooms />
    <ToastProbe />
    <AnalysisChartFrame chartId="chart-1" title="Chart" series={chart.series ?? series} compareSeries={chart.compareSeries ?? compareSeries} markLines={chart.markLines} unit="ea" size={chart.size} valueFormat={chart.valueFormat} {...frameOverrides(chart.frame ?? {})} />
  </PlatformProvider></I18nProvider>);
}
const brushAndOpenNote = async () => {
  fireEvent.click(await screen.findByText('fake-brush'));
  fireEvent.click(await screen.findByRole('button', { name: '주석' }));
};

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { brushRangeOverride = null; errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); errorSpy.mockRestore(); });

describe('AnalysisChartFrame follows the menu manifest features (06 §16, issue #103)', () => {
  it('offers no Compare, Annotate or Export when the menu declares none, and never reads annotations', async () => {
    const f = fixture();
    mount(f.adapter, off);
    await screen.findByRole('button', { name: '구간 선택' });
    expect(screen.queryByRole('button', { name: '비교' })).toBeNull();
    expect(screen.queryByRole('button', { name: '주석' })).toBeNull();
    expect(screen.queryByRole('button', { name: '내보내기' })).toBeNull();
    // 확대·구간 선택·초기화는 manifest 게이트가 아니다.
    expect(screen.getByRole('button', { name: '구간 선택' })).toBeTruthy();
    expect(f.list).not.toHaveBeenCalled();
  });

  it('the sunken selection summary keeps secondary range statistics (DESIGN.md pairing)', async () => {
    mount(fixture().adapter, off);
    fireEvent.click(await screen.findByText('fake-brush'));
    const summary = screen.getByRole('region', { name: '선택 요약' });
    expect(summary.className).toContain('bg-surface-sunken');
    const hint = within(summary).getByText(/n=/);
    expect(hint.className).toContain('text-text-secondary');
    expect(hint.className).not.toContain('text-text-muted');
  });

  it('keeps same-data table column headers readable on sunken', async () => {
    mount(fixture().adapter, off);
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    const headers = within(await screen.findByRole('table')).getAllByRole('columnheader');
    expect(headers).toHaveLength(2);
    for (const header of headers) {
      expect(header.closest('thead')?.className).toContain('bg-surface-sunken');
      expect(header.className).toContain('text-text-secondary');
      expect(header.className).not.toContain('text-text-muted');
    }
  });

  it('returns from the table to the chart (#4583)', async () => {
    // The toolbar can appear before the chart's code has loaded.
    await chartChunk.preload();
    mount(fixture().adapter, off);
    const toggle = await screen.findByRole('button', { name: '표로 보기' });
    expect(screen.getByRole('img')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(await screen.findByRole('table')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('offers all three when the menu declares them', async () => {
    mount(fixture().adapter, on);
    expect(await screen.findByRole('button', { name: '비교' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '주석' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '내보내기' })).toBeTruthy();
  });
});

it('closes the range editor and disables result actions on a prior result while its table stays readable', async () => {
  const f = fixture();
  const registry = registryWith(on);
  const data: ChartSeries[] = [{ id: 'room', name: 'Rooms', unit: 'h', color: 'chart-blue', points: [['PHOTO', 4], ['ETCH', 6]] }];
  const ui = (state: 'current' | 'prior') => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
    <QueryPanelContentContext.Provider value={state}>
      <TransientOverlayScope active={state === 'current'}>
        <AnalysisChartFrame chartId="room" title="Rooms" xType="category" series={data} unit="h" />
      </TransientOverlayScope>
    </QueryPanelContentContext.Provider>
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(ui('current'));
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  expect(await screen.findByRole('combobox', { name: '구간 시작' })).toBeInTheDocument();
  rerender(ui('prior'));
  // The editor is portalled outside the result; the inactive overlay scope of a prior result closes it.
  await waitFor(() => expect(screen.queryByRole('combobox', { name: '구간 시작' })).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: '구간 선택' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '내보내기' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(await screen.findByRole('table', { name: 'Rooms' })).toHaveTextContent('PHOTO');
});

it('blocks consumer chart actions on a prior result while leaving its table readable', async () => {
  const f = fixture();
  const registry = registryWith(on);
  const drill = vi.fn();
  const exportRows = vi.fn();
  const data: ChartSeries[] = [{ id: 'room', name: 'Rooms', unit: 'h', color: 'chart-blue', points: [['PHOTO', 4], ['ETCH', 6]] }];
  const ui = (state: 'current' | 'prior') => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
    <QueryPanelContentContext.Provider value={state}>
      <AnalysisChartFrame chartId="room" title="Rooms" xType="category" series={data} unit="h"
        toolbarStart={<><button type="button" onClick={drill}>Drill rows</button><button type="button" onClick={exportRows}>Export rows</button></>} />
    </QueryPanelContentContext.Provider>
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(ui('current'));
  expect(screen.getByRole('button', { name: 'Drill rows' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Export rows' })).toBeEnabled();
  rerender(ui('prior'));
  // The slot stays mounted so a keep-previous refresh does not redraw it; `inert` blocks it in the browser (jsdom does not enforce inert).
  for (const name of ['Drill rows', 'Export rows']) expect(screen.getByText(name).closest('[inert]')).not.toBeNull();
  rerender(ui('current'));
  for (const name of ['Drill rows', 'Export rows']) expect(screen.getByRole('button', { name }).closest('[inert]')).toBeNull();
  expect(drill).not.toHaveBeenCalled();
  expect(exportRows).not.toHaveBeenCalled();
  rerender(ui('prior'));
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(await screen.findByRole('table', { name: 'Rooms' })).toHaveTextContent('PHOTO');
});

describe('wheel over the plot (#700, 06 §16)', () => {
  // The inner listener stands in for zrender's own wheel handler on the instance div.
  const wheel = async (init: WheelEventInit) => {
    const { adapter } = fixture();
    mount(adapter, off);
    const plot = await screen.findByRole('img', { name: /Chart/ });
    const reached = vi.fn((event: Event) => event.preventDefault());
    plot.addEventListener('wheel', reached);
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100, ...init });
    plot.dispatchEvent(event);
    return { reached, event };
  };
  it('lets a plain wheel scroll the page: the plot never sees it and nothing is prevented', async () => {
    const { reached, event } = await wheel({});
    expect(reached).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
  it('passes Shift+wheel through to the plot (ECharts zoom)', async () => {
    const { reached } = await wheel({ shiftKey: true });
    expect(reached).toHaveBeenCalledTimes(1);
  });
});

describe('chart stroke aliases (#203)', () => {
  it('uses a stroke alias for line series and keeps the chart fill on bars', async () => {
    const root = document.documentElement;
    const names = ['--chart-blue', '--chart-blue-stroke'];
    const previous = new Map(names.map(name => [name, root.style.getPropertyValue(name)]));
    root.style.setProperty('--chart-blue', '59 156 255');
    root.style.setProperty('--chart-blue-stroke', '37 119 204');
    plottedSeries = [];
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');

    try {
      render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registryWith(off)}>
        <AnalysisChartFrame chartId="chart-strokes" title="Chart strokes" unit="ea" series={[
          { id: 'line', name: 'Line', color: 'chart-blue', points: [['2026-09-01T00:00:00', 1]] },
          { id: 'bar', name: 'Bar', color: 'chart-blue', kind: 'bar', points: [['2026-09-01T00:00:00', 1]] },
        ]} />
      </PlatformProvider></I18nProvider>);

      await screen.findByText('fake-brush');
      expect(plottedSeries.find(item => item.id === 'line')?.lineStyle?.color).toBe('rgb(37,119,204)');
      expect(plottedSeries.find(item => item.id === 'line')?.itemStyle?.color).toBe('rgb(59,156,255)');
      expect(plottedSeries.find(item => item.id === 'bar')?.itemStyle?.color).toBe('rgb(59,156,255)');
      // Legend swatches follow their mark: a stroke-colored line or a filled bar square with stroke outline.
      const swatch = (name: string) => screen.getByText(name, { selector: 'label' });
      expect(swatch('Line').querySelector('svg line')?.getAttribute('stroke')).toBe('rgb(37,119,204)');
      const barSwatch = swatch('Bar').querySelector('span[aria-hidden]') as HTMLElement;
      expect(barSwatch.style.backgroundColor).toBe('rgb(59, 156, 255)');
      expect(barSwatch.style.borderColor).toBe('rgb(37, 119, 204)');
    } finally {
      for (const [name, value] of previous) {
        if (value) root.style.setProperty(name, value); else root.style.removeProperty(name);
      }
    }
  });

  it('derives the brush band from the selection colour token at the shared band opacity (#297, #2736)', async () => {
    const root = document.documentElement;
    const names = ['--chart-selection-outline', '--chart-blue'];
    const previous = new Map(names.map(name => [name, root.style.getPropertyValue(name)]));
    // Channels off any literal: reverting the fill to a literal or to chart-blue must fail here.
    root.style.setProperty('--chart-selection-outline', '10 20 30');
    root.style.setProperty('--chart-blue', '59 156 255');
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    try {
      render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registryWith(off)}>
        <AnalysisChartFrame chartId="chart-brush-fill" title="Brush fill" unit="ea" series={series} />
      </PlatformProvider></I18nProvider>);
      await screen.findByText('fake-brush');
      expect(plottedBrush?.brushStyle?.color).toBe('rgba(10,20,30,0.1)');
      expect(plottedBrush?.brushStyle?.borderColor).toBe('rgb(10,20,30)');
    } finally {
      for (const [name, value] of previous) {
        if (value) root.style.setProperty(name, value); else root.style.removeProperty(name);
      }
    }
  });
});

describe('data table and CSV share one x-union row projection (#297)', () => {
  const spread: ChartSeries[] = [
    { id: 'a', name: 'rate, %', color: 'chart-blue', points: [['2026-10-02T00:00:00', 10]] },
    { id: 'b', name: 'say "hi"', color: 'chart-teal', points: [['2026-10-01T00:00:00', 20]] },
    { id: 'c', name: '행\n분리', color: 'chart-series-3', points: [['2026-10-03T00:00:00', null]] },
  ];
  // jsdom Blob has no .text(); readAsText goes through the UTF-8 decoder and consumes the BOM, so the BOM is
  // asserted from raw leading bytes — same approach as PlatformDataTable.test.tsx.
  const blobText = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  const blobStartsWithBom = (blob: Blob) => new Promise<boolean>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer).slice(0, 3).toString() === '239,187,191');
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

  it('shows each series under its own date instead of the first series indexes', async () => {
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM', { series: spread });
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    const rows = within(await screen.findByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(4);
    const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map(cell => cell.textContent);
    expect(cells(itemAt(rows, 1))).toEqual(['2026-10-01 00:00', '데이터 없음', '20', '데이터 없음']);
    expect(cells(itemAt(rows, 2))).toEqual(['2026-10-02 00:00', '10', '데이터 없음', '데이터 없음']);
    // A null point is unknown, never 0.
    expect(cells(itemAt(rows, 3))).toEqual(['2026-10-03 00:00', '데이터 없음', '데이터 없음', '미측정']);
  });

  it('exports the same projection with RFC 4180 cells and bare numbers', async () => {
    const blobs: Blob[] = [];
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return 'blob:test'; };
    const revoked = vi.fn();
    URL.revokeObjectURL = revoked;
    try {
      mount(fixture().adapter, on, '/?v=1&scopeId=MEM', { series: spread });
      fireEvent.click(await screen.findByRole('button', { name: '내보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
      expect(blobs).toHaveLength(1);
      await expect(blobStartsWithBom(itemAt(blobs, 0))).resolves.toBe(true);
      await expect(blobText(itemAt(blobs, 0))).resolves.toBe(
        '# Chart · scopeId=MEM · from= · to= · unit=ea\r\n'
        + 'x,"rate, % (ea)","say ""hi"" (ea)","행\n분리 (ea)"\r\n'
        + '2026-10-01T00:00:00,,20,\r\n'
        + '2026-10-02T00:00:00,10,,\r\n'
        + '2026-10-03T00:00:00,,,\r\n',
      );
      // The shared download helper revokes after the click settles; wait so it runs before the original is restored.
      await vi.waitFor(() => expect(revoked).toHaveBeenCalledWith('blob:test'), { timeout: 2000 });
    } finally {
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
      click.mockRestore();
    }
  });

  it('follows series visibility: hidden series lose their column and their x joins the union', async () => {
    const sparse: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-blue', points: [['2026-10-01T00:00:00', 0]] },
      { id: 'b', name: 'B', color: 'chart-teal', points: [['2026-10-01T00:00:00', null], ['2026-10-02T00:00:00', 3]] },
    ];
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM', { series: sparse });
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    const table = await screen.findByRole('table');
    expect(table).toHaveAccessibleName('Chart'); // aria-labelledby → the chart title id (06 §26 table access path)
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['시각', 'A (ea)', 'B (ea)']);
    // 0 is a value; only null renders as not measured.
    expect(within(table).getAllByRole('row')[1]?.textContent).toContain('0');
    fireEvent.click(within(screen.getByRole('group', { name: '범례' })).getByRole('checkbox', { name: 'A' }));
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['시각', 'B (ea)']));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(itemAt(rows, 1)).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['2026-10-01 00:00', '미측정']);
    expect(within(itemAt(rows, 2)).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['2026-10-02 00:00', '3']);
  });

  it('collapses duplicate axis categories to one row in categories order (F2)', async () => {
    const dupes: ChartSeries[] = [{ id: 'h', name: 'H', color: 'chart-blue', points: [['b', 3], ['a', 2], ['a', 1]] }];
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={fixture().adapter} registry={registryWith(off)}>
      <AnalysisChartFrame chartId="chart-cat" title="Categories" unit="ea" xType="category" series={dupes} />
    </PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    const rows = within(await screen.findByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(3);
    // Each distinct x once, in categories order; the repeated 'a' keeps its first-seen value.
    expect(within(itemAt(rows, 1)).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['b', '3']);
    expect(within(itemAt(rows, 2)).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['a', '2']);
  });
});

describe('range apply confirmation stays an inline named group (#297)', () => {
  it('opens as a named group, never an alertdialog, and cancels in place', async () => {
    mount(fixture().adapter, off);
    fireEvent.click(await screen.findByText('fake-brush'));
    const summary = screen.getByRole('region', { name: '선택 요약' });
    fireEvent.click(within(summary).getByRole('button', { name: '분석 구간으로 적용' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const confirmRow = within(summary).getByRole('group', { name: '구간 적용 확인' });
    expect(confirmRow).toBeTruthy();
    fireEvent.click(within(confirmRow).getByRole('button', { name: '취소' }));
    expect(within(summary).queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
  });

  it('returns keyboard focus when the confirm row closes: cancel to the apply button, apply to the brush toggle', async () => {
    mount(fixture().adapter, off);
    fireEvent.click(await screen.findByText('fake-brush'));
    const summary = screen.getByRole('region', { name: '선택 요약' });
    const openConfirm = async () => {
      fireEvent.click(within(summary).getByRole('button', { name: '분석 구간으로 적용' }));
      return within(summary).getByRole('group', { name: '구간 적용 확인' });
    };
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: '취소' }));
    expect(document.activeElement).toBe(within(summary).getByRole('button', { name: '분석 구간으로 적용' }));
    // Apply rewrites the global period, so the selection (and with it this row) disappears; the toolbar's
    // brush toggle is the stable anchor then.
    fireEvent.click(within(await openConfirm()).getByRole('button', { name: '적용' }));
    expect(screen.queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '구간 선택' }));
  });
});

describe('toolbar speaks the UI language (#302, #297)', () => {
  it.each([1, 2])('keeps Brush under More with %i direct-range categories', async count => {
    mount(fixture().adapter, off, undefined, {
      series: [{ ...itemAt(series, 0), kind: 'line', points: itemAt(series, 0).points.slice(0, count) }],
      frame: { xType: 'category', directRange: { value: null, onChange: vi.fn() } },
    });
    const toolbar = await screen.findByRole('toolbar', { name: '차트 동작' });
    expect(within(toolbar).queryByRole('button', { name: '구간 선택' })).toBeNull();
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Chart 더보기' }));
    const more = await screen.findByRole('dialog', { name: 'Chart 더보기 메뉴' });
    expect(within(more).getByRole('button', { name: '구간 선택' })).toBeTruthy();
  });

  it('labels the chart actions and the popover terms in Korean in Korean mode', async () => {
    mount(fixture().adapter, on);
    const toolbar = await screen.findByRole('toolbar', { name: '차트 동작' });
    for (const name of ['확대', '구간 선택', '초기화', '비교', '주석', '내보내기', 'Chart 더보기']) {
      expect(within(toolbar).getByRole('button', { name })).toBeTruthy();
    }
    // No selection yet: the annotate hint names the Brush action in Korean too.
    expect(within(toolbar).getByRole('button', { name: '주석' })).toHaveAttribute('title', '구간 선택으로 구간을 먼저 선택하세요');
    fireEvent.click(within(toolbar).getByRole('button', { name: / 더보기$/ }));
    expect(await screen.findByText(/확대·구간 선택·시리즈 표시·비교는/)).toBeTruthy();
    // The last sentence follows the same vocabulary as the toolbar (초기화), never the English term.
    expect(await screen.findByText(/초기화 후에도 유지됩니다/)).toBeTruthy();
    expect(screen.queryByText(/Reset/)).toBeNull();
    expect(screen.queryByRole('region', { name: '선택 요약' })).toBeNull();
  });
});

describe('chart card sizing and toolbar wrapping (#297 FIX1 UX)', () => {
  it('lets the card shrink in its cell and wraps the toolbar line-by-line with the tail buttons bundled', async () => {
    mount(fixture().adapter, on);
    const card = await screen.findByRole('region', { name: 'Chart' });
    // The plot canvas owns a fixed px width; min-w-0 keeps it from becoming the card's min-content, so a
    // one-column → two-column switch can shrink the card and the ResizeObserver sees the new width.
    expect(card.className).toContain('min-w-0');
    const toolbar = within(card).getByRole('toolbar', { name: '차트 동작' });
    expect(toolbar.className).toContain('flex-wrap');
    // The tail (Export + More) is one wrap unit, so it never strands alone on its own line.
    const tail = toolbar.querySelector('[data-chart-toolbar-tail]') as HTMLElement;
    expect(tail).toBeTruthy();
    expect(within(tail).getByRole('button', { name: '내보내기' })).toBeTruthy();
    expect(within(tail).getByRole('button', { name: / 더보기$/ })).toBeTruthy();
    // The core action row wraps in source order ahead of the bundled tail.
    const front = tail.previousElementSibling as HTMLElement;
    expect(front.className).toContain('flex-wrap');
    expect(within(front).getByRole('button', { name: '구간 선택' })).toBeTruthy();
    expect(within(front).getByRole('button', { name: '초기화' })).toBeTruthy();
    expect(within(front).getByRole('button', { name: '비교' })).toBeTruthy();
  });
});

describe('chart legend and comparison encoding (#207)', () => {
  it('keeps a plain legend with Compare off and groups current and previous series when Compare is on', async () => {
    mount(fixture().adapter, on);
    await screen.findByRole('button', { name: '비교' });

    const legend = screen.getByRole('group', { name: '범례' });
    expect(within(legend).queryByText('현재 기간')).toBeNull();
    expect(within(legend).queryByText('이전 기간')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    const current = await screen.findByRole('group', { name: '현재 기간' });
    const previous = screen.getByRole('group', { name: '이전 기간' });
    const currentHeading = within(current).getByText('현재 기간');
    const previousHeading = within(previous).getByText('이전 기간');
    expect.soft(current.getAttribute('aria-label')).toBeNull();
    expect.soft(current.getAttribute('aria-labelledby')).toBe(currentHeading.id);
    expect.soft(previous.getAttribute('aria-label')).toBeNull();
    expect.soft(previous.getAttribute('aria-labelledby')).toBe(previousHeading.id);
    expect(within(current).getByText('S1', { selector: 'label' })).toBeTruthy();
    expect(within(previous).getByText('S2', { selector: 'label' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: '현재 기간' })).toBeNull();
      expect(screen.queryByRole('group', { name: '이전 기간' })).toBeNull();
    });
    expect(screen.getByText('S1', { selector: 'label' })).toBeTruthy();
    expect(screen.queryByText('S2', { selector: 'label' })).toBeNull();
  });

  it('removes a previous-period series from the plot when its legend checkbox is cleared', async () => {
    mount(fixture().adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '비교' }));
    await waitFor(() => expect(plottedSeries.some(item => item.id === 's2')).toBe(true));

    fireEvent.click(within(screen.getByRole('group', { name: '이전 기간' })).getByRole('checkbox', { name: 'S2' }));
    await waitFor(() => expect(plottedSeries.some(item => item.id === 's2')).toBe(false));
  });

  it('does not render period headings when Compare is unavailable or has no previous series', async () => {
    mount(fixture().adapter, off);
    await screen.findByRole('button', { name: '구간 선택' });
    expect(screen.queryByText('현재 기간')).toBeNull();
    expect(screen.queryByText('이전 기간')).toBeNull();

    cleanup();
    mount(fixture().adapter, on, '/?v=1&scopeId=MEM', { compareSeries: [] });
    await screen.findByRole('button', { name: '구간 선택' });
    expect(screen.queryByRole('button', { name: '비교' })).toBeNull();
    expect(screen.queryByText('현재 기간')).toBeNull();
    expect(screen.queryByText('이전 기간')).toBeNull();
  });

  it('keeps wrapping period rows when more than four corresponding series are present', async () => {
    const many: ChartSeries[] = Array.from({ length: 5 }, (_, index) => ({
      id: `current-${index}`,
      name: `Current ${index + 1}`,
      color: 'chart-blue',
      points: itemAt(series, 0).points,
    }));
    const previous = many.slice(0, 2).map((item, index) => ({ ...item, id: `previous-${index}`, name: `Previous ${index + 1}` }));
    mount(fixture().adapter, on, '/?v=1&scopeId=MEM', { series: many, compareSeries: previous });
    fireEvent.click(await screen.findByRole('button', { name: '비교' }));

    const legend = screen.getByRole('group', { name: '범례' });
    expect(legend.querySelector('[data-period-legend-grid]')).toBeNull();
    const current = within(legend).getByRole('group', { name: '현재 기간' });
    expect(current.className).toContain('flex-wrap');
    for (const item of many) expect(within(current).getByText(item.name, { selector: 'label' })).toBeTruthy();
  });

  it('derives previous line patterns, matches their legend swatches, outlines bars, and neutralizes reference lines', async () => {
    const root = document.documentElement;
    const values = {
      '--chart-blue': '59 156 255', '--chart-blue-stroke': '37 119 204',
      '--chart-teal': '0 163 181', '--chart-teal-stroke': '0 128 144',
      '--chart-series-3': '161 116 245', '--chart-series-3-stroke': '129 84 206',
      '--cat-amber': '217 119 6', '--cat-amber-stroke': '180 83 9',
      '--border-control': '95 105 115', '--text-secondary': '35 45 55',
    };
    const previous = new Map(Object.keys(values).map(name => [name, root.style.getPropertyValue(name)]));
    for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);

    try {
      mount(fixture().adapter, on, '/?v=1&scopeId=MEM', {
        series: [
          { id: 'p50', name: 'P50', color: 'chart-blue', points: itemAt(series, 0).points },
          { id: 'p95', name: 'P95', color: 'chart-teal', points: itemAt(series, 0).points, dashed: true },
          { id: 'runs', name: 'Run count', color: 'chart-series-3', kind: 'bar', points: itemAt(series, 0).points },
        ],
        compareSeries: [
          { id: 'p50-prev', name: 'P50 previous', color: 'chart-series-3', points: itemAt(series, 0).points },
          { id: 'p95-prev', name: 'P95 previous', color: 'cat-amber', points: itemAt(series, 0).points, dashed: true },
        ],
        markLines: [{ y: 12, label: 'P95 reference' }],
      });
      fireEvent.click(await screen.findByRole('button', { name: '비교' }));
      await screen.findByText('fake-brush');

      const plotted = (id: string) => plottedSeries.find(item => item.id === id);
      expect.soft(plotted('p50')?.lineStyle?.type).toBe('solid');
      expect.soft(plotted('p95')?.lineStyle?.type).toEqual([8, 4]);
      expect.soft(plotted('p50-prev')?.lineStyle?.type).toEqual([2, 2]);
      expect.soft(plotted('p95-prev')?.lineStyle?.type).toEqual([8, 3, 2, 3]);
      expect(plotted('p95-prev')?.lineStyle?.color).toBe('rgb(180,83,9)');

      const legend = screen.getByRole('group', { name: '범례' });
      const swatch = (name: string) => within(legend).getByText(name, { selector: 'label' });
      expect.soft(swatch('P50').querySelector('svg line')?.getAttribute('stroke-dasharray')).toBeNull();
      expect.soft(swatch('P95').querySelector('svg line')?.getAttribute('stroke-dasharray')).toBe('8 4');
      expect.soft(swatch('P50 previous').querySelector('svg line')?.getAttribute('stroke-dasharray')).toBe('2 2');
      expect.soft(swatch('P95 previous').querySelector('svg line')?.getAttribute('stroke-dasharray')).toBe('8 3 2 3');
      expect(swatch('P95 previous').querySelector('svg line')?.getAttribute('stroke')).toBe('rgb(180,83,9)');

      const grid = screen.getByRole('group', { name: '범례' }).querySelector('[data-period-legend-grid]') as HTMLElement | null;
      expect.soft(grid?.style.gridTemplateColumns).toBe('repeat(4, max-content)');
      if (grid) {
        const gridColumn = (id: string) => (grid.querySelector(`[data-legend-series-id="${id}"]`) as HTMLElement).style.gridColumn;
        expect.soft(gridColumn('p50')).toBe(gridColumn('p50-prev'));
        expect.soft(gridColumn('p95')).toBe(gridColumn('p95-prev'));
      }

      const barSwatch = swatch('Run count').querySelector('[aria-hidden="true"]') as HTMLElement;
      expect(barSwatch.tagName).toBe('SPAN');
      expect(barSwatch.className).toContain('size-3');
      expect(barSwatch.style.borderWidth).toBe('2px');
      expect(barSwatch.style.backgroundColor).toBe('rgb(161, 116, 245)');
      expect(barSwatch.style.borderColor).toBe('rgb(129, 84, 206)');

      const markLine = plottedSeries.find(s => s.markArea)?.markLine;
      expect(markLine?.lineStyle?.color).toBe('rgb(35,45,55)');
      expect(markLine?.label?.color).toBe('rgb(35,45,55)');
      // The label sits inside the plot end so the right grid edge does not clip it.
      expect(markLine?.label?.position).toBe('insideEndTop');
    } finally {
      for (const [name, value] of previous) {
        if (value) root.style.setProperty(name, value); else root.style.removeProperty(name);
      }
    }
  });
});

describe('chart annotations are keyed by chart and Scope (06 §16 layer 4)', () => {
  it('saves under the current Scope, then shows the row from the server', async () => {
    const f = fixture();
    mount(f.adapter, on);
    await waitFor(() => expect(f.list).toHaveBeenCalledWith({ chartId: 'chart-1', scopeId: 'MEM', axisKind: 'time', from: null, to: null }, expect.anything()));
    await brushAndOpenNote();
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: 'PM 작업' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    expect(f.save.mock.calls[0]?.[0]).toEqual({ chartId: 'chart-1', scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00', text: 'PM 작업' });
    expect(await screen.findByText(/PM 작업/)).toBeTruthy();
  });

  it('keeps the selection label clear of a note saved over the same range (#320)', async () => {
    const f = fixture();
    mount(f.adapter, on);
    await brushAndOpenNote();
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: 'PM 작업' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText(/PM 작업/);
    const areas = plottedSeries.find(s => s.markArea)?.markArea?.data ?? [];
    // markArea labels default to `top`: same range + same position = the two labels draw on top of each other.
    // A raised layer draws the selection label (#4522), and the band is a layer without one (#4531), so read the labels that are painted.
    const painted = plottedSeries.flatMap(s => s.markArea?.data ?? []).filter(([start]) => start.label?.show !== false);
    const position = (name: string) => painted.find(([start]) => start.name === name)?.[0].label?.position ?? 'top';
    expect(areas.map(([start]) => start.name)).toEqual(['PM 작업']);
    expect(plottedSeries.some(s => s.id === '__selectionBand')).toBe(true);
    expect(painted.map(([start]) => start.name).sort()).toEqual(['PM 작업', '선택']);
    expect(position('선택')).not.toBe(position('PM 작업'));
  });

  it('a site switch hides the previous site’s notes and reads the new site’s', async () => {
    const f = fixture();
    f.rows.push({ id: 'x1', chartId: 'chart-1', scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00', text: 'MEM 전용 메모', at: '2026-09-29T09:00', mine: false });
    mount(f.adapter, on);
    expect(await screen.findByText(/MEM 전용 메모/)).toBeTruthy();
    fireEvent.click(screen.getByText('to-fdry'));
    await waitFor(() => expect(f.list).toHaveBeenLastCalledWith({ chartId: 'chart-1', scopeId: 'FDRY', axisKind: 'time', from: null, to: null }, expect.anything()));
    await waitFor(() => expect(screen.queryByText(/MEM 전용 메모/)).toBeNull());
  });

  it('with no Scope selected it neither reads nor writes: Annotate is disabled', async () => {
    const f = fixture();
    mount(f.adapter, on, '/?v=1');
    fireEvent.click(await screen.findByText('fake-brush'));
    expect((await screen.findByRole('button', { name: '주석' })).hasAttribute('disabled')).toBe(true);
    expect(f.list).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });

  it('a rejected save keeps the typed text and shows no row', async () => {
    const f = fixture();
    f.save.mockResolvedValueOnce(none_('forbidden'));
    mount(f.adapter, on);
    await brushAndOpenNote();
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: '거부될 메모' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장' })); });
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText('주석 내용') as HTMLInputElement).value).toBe('거부될 메모');
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('a save that finishes after the editor was cancelled and reopened does not clear the newer draft', async () => {
    const f = fixture();
    let release: () => void = () => {};
    const inner = f.save.getMockImplementation()!;
    f.save.mockImplementationOnce(input => new Promise(resolve => { release = () => resolve(inner(input)); }));
    mount(f.adapter, on);
    await brushAndOpenNote();
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: '메모 A' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByRole('button', { name: '주석' }));
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: '메모 B' } });
    await act(async () => { release(); });
    await waitFor(() => expect(f.list.mock.calls.length).toBeGreaterThan(1));
    expect((screen.getByLabelText('주석 내용') as HTMLInputElement).value).toBe('메모 B');
  });

  it('a failed annotation lookup says so and can be retried, instead of looking like "no annotations"', async () => {
    const f = fixture();
    f.list.mockResolvedValueOnce(none_('forbidden'));
    mount(f.adapter, on);
    expect(await screen.findByRole('alert')).toHaveTextContent('주석을 불러오지 못했습니다');
    f.rows.push({ id: 'r1', chartId: 'chart-1', scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00', text: '재시도 후 보이는 메모', at: '2026-09-29T09:00', mine: false });
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText(/재시도 후 보이는 메모/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('keyboard range, bar snap, and compare clip (06 §16, #307)', () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
  afterAll(() => {
    if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });

  const hour = (day: string, h: number) => `${day}T${String(h).padStart(2, '0')}:00:00`;
  const hourly = (day: string, from: number, toInclusive: number, id: string, name: string): ChartSeries => ({
    id, name, color: id === 's1' ? 'chart-blue' : 'chart-series-3',
    points: Array.from({ length: toInclusive - from + 1 }, (_, i) => [hour(day, from + i), 1]),
  });
  const currentDay = hourly('2026-10-16', 16, 22, 's1', 'S1');
  const previousDay = hourly('2026-10-15', 16, 22, 'prev', 'Prev');
  const period = '/?v=1&scopeId=MEM&from=2026-10-16T16:00:00&to=2026-10-16T23:00:00';
  const summary = () => screen.getByRole('region', { name: '선택 요약' });
  const pick = async (combobox: string, option: string) => {
    fireEvent.click(screen.getByRole('combobox', { name: combobox }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };

  it('a quick range fills the selection summary and does not change the URL', async () => {
    mount(fixture().adapter, off, period, { series: [currentDay], compareSeries: [] });
    const before = window.location.search;
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '1시간' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 22:00 – 2026-10-16 23:00');
    expect(summary().textContent).toContain('n=1');
    expect(window.location.search).toBe(before);
    expect(within(summary()).getByRole('button', { name: '분석 구간으로 적용' })).toBeTruthy();
  });

  it('says there are no values to summarize when the selection covers only empty bars', async () => {
    const withEmptyLast: ChartSeries = { id: 's1', name: 'S1', color: 'chart-blue', points: currentDay.points.map(([x], i, all) => [x, i === all.length - 1 ? null : 1]) };
    mount(fixture().adapter, off, period, { series: [withEmptyLast], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '1시간' }));
    expect(summary().textContent).toContain('선택 구간에 요약할 값이 없습니다. 시작·끝을 바꾸거나 더 넓은 구간을 선택하세요.');
    // 기존 n=0 표기는 그대로 둔다.
    expect(summary().textContent).toContain('n=0');
  });

  it('does not show the empty-range note while the selection has values', async () => {
    mount(fixture().adapter, off, period, { series: [currentDay], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '1시간' }));
    expect(summary().textContent).toContain('n=1');
    expect(summary().textContent).not.toContain('선택 구간에 요약할 값이 없습니다');
  });

  it('start and end plus 선택 produce the same summary as the matching quick range', async () => {
    mount(fixture().adapter, off, period, { series: [currentDay], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '4시간' }));
    const viaPreset = summary().textContent;
    expect(viaPreset).toContain('선택 구간: 2026-10-16 19:00 – 2026-10-16 23:00');
    expect(viaPreset).toContain('n=4');
    fireEvent.click(within(summary()).getByRole('button', { name: '지우기' }));
    // Brush is still on: the first press turns it off, the second reopens the editor (#3141).
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    await pick('구간 시작', '2026-10-16 19:00');
    await pick('구간 끝', '2026-10-16 23:00');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '선택' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 19:00 – 2026-10-16 23:00');
    expect(summary().textContent).toContain('n=4');
  });

  it('전체 and the last bar both end at the query end so the last bar stays in the summary', async () => {
    mount(fixture().adapter, off, period, { series: [currentDay], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '전체' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 16:00 – 2026-10-16 23:00');
    expect(summary().textContent).toContain('n=7');
    fireEvent.click(within(summary()).getByRole('button', { name: '지우기' }));
    // Brush is still on: the first press turns it off, the second reopens the editor (#3141).
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    await pick('구간 시작', '2026-10-16 22:00');
    await pick('구간 끝', '2026-10-16 23:00');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '선택' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 22:00 – 2026-10-16 23:00');
    expect(summary().textContent).toContain('n=1');
  });

  it('a single bar can be selected, and a quick range longer than the data is not offered', async () => {
    const one: ChartSeries = { id: 's1', name: 'S1', color: 'chart-blue', points: [['2026-10-16T16:00:00', 5]] };
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM&from=2026-10-16T16:00:00&to=2026-10-16T17:00:00', { series: [one], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    expect(await screen.findByRole('button', { name: '1시간' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '4시간' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '전체' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 16:00 – 2026-10-16 17:00');
    expect(summary().textContent).toContain('n=1');
  });

  it('includes a query start that is earlier than the first bar', async () => {
    const bars: ChartSeries = { id: 's1', name: 'S1', color: 'chart-blue', points: [['2026-10-16T16:00:00', 1], ['2026-10-16T17:00:00', 1]] };
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM&from=2026-10-16T15:30:00&to=2026-10-16T18:00:00', { series: [bars], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    await screen.findByRole('button', { name: '전체' });
    expect(screen.queryByRole('button', { name: '4시간' })).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: '구간 시작' }));
    expect(await screen.findByRole('option', { name: '2026-10-16 15:30' })).toBeTruthy();
    // The open list hides the rest of the page; close it before using the quick range.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '전체' }));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 15:30 – 2026-10-16 18:00');
    expect(summary().textContent).toContain('n=2');
  });

  it('offers no keyboard range when the query has no end', async () => {
    mount(fixture().adapter, off);
    await screen.findByRole('button', { name: '구간 선택' });
    expect(screen.queryByRole('group', { name: '빠른 구간 선택' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: '구간 시작' })).toBeNull();
    expect(screen.queryByRole('button', { name: '1시간' })).toBeNull();
    expect(screen.queryByRole('button', { name: '전체' })).toBeNull();
  });

  it('keeps the raw second-precision brush when the query has no end', async () => {
    const bars: ChartSeries = { id: 's1', name: 'S1', color: 'chart-blue', points: [['2026-10-16T16:00:00', 1], ['2026-10-16T17:00:00', 1], ['2026-10-16T18:00:00', 1]] };
    brushRangeOverride = [atMs('2026-10-16T16:14:48'), atMs('2026-10-16T17:41:39')];
    mount(fixture().adapter, off, undefined, { series: [bars], compareSeries: [] });
    fireEvent.click(await screen.findByText('fake-brush'));
    // 06 §16: 조회 끝이 없으면 막대 경계로 맞추지 않고 초 단위 원래 구간을 쓴다.
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 16:14 – 2026-10-16 17:41');
    expect(screen.queryByRole('combobox', { name: '구간 시작' })).toBeNull();
    expect(screen.queryByRole('group', { name: '빠른 구간 선택' })).toBeNull();
  });

  it('snaps a time brush outward onto hourly bar boundaries', async () => {
    brushRangeOverride = [atMs('2026-10-16T16:14:48'), atMs('2026-10-16T22:41:39')];
    mount(fixture().adapter, off, period, { series: [currentDay], compareSeries: [] });
    fireEvent.click(await screen.findByText('fake-brush'));
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 16:00 – 2026-10-16 23:00');
  });

  it('clips a brush that crosses the previous period and the apply confirmation uses the clipped range', async () => {
    brushRangeOverride = [atMs('2026-10-15T20:30:00'), atMs('2026-10-16T18:30:00')];
    mount(fixture().adapter, on, period, { series: [currentDay], compareSeries: [previousDay] });
    fireEvent.click(await screen.findByRole('button', { name: '비교' }));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.click(screen.getByRole('combobox', { name: '구간 시작' }));
    expect(screen.queryByRole('option', { name: /2026-10-15/ })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByText('fake-brush'));
    expect(summary().textContent).not.toContain('2026-10-15');
    expect(summary().textContent).toContain('선택 구간: 2026-10-16 16:00 – 2026-10-16 19:00');
    expect(summary().textContent).toContain('비교 중인 이전 기간에 걸친 부분을 현재 기간으로 잘랐습니다.');
    fireEvent.click(within(summary()).getByRole('button', { name: '분석 구간으로 적용' }));
    const confirmRow = within(summary()).getByRole('group', { name: '구간 적용 확인' });
    expect(confirmRow.textContent).toContain('2026-10-16 16:00:00 → 2026-10-16 19:00:00');
    expect(confirmRow.textContent).not.toContain('2026-10-15');
  });

  it('selects nothing and says why when the brush is entirely in the previous period', async () => {
    brushRangeOverride = [atMs('2026-10-15T17:10:00'), atMs('2026-10-15T20:40:00')];
    mount(fixture().adapter, on, period, { series: [currentDay], compareSeries: [previousDay] });
    fireEvent.click(await screen.findByRole('button', { name: '비교' }));
    fireEvent.click(screen.getByText('fake-brush'));
    expect(summary().textContent).not.toContain('선택 구간:');
    expect(summary().textContent).toContain('고른 구간이 모두 이전 기간이라 선택하지 않았습니다.');
    expect(within(summary()).queryByRole('button', { name: '분석 구간으로 적용' })).toBeNull();
  });

  it('clips an open apply confirmation when Compare turns on, including the URL it writes', async () => {
    brushRangeOverride = [atMs('2026-10-15T20:00:00'), atMs('2026-10-16T18:30:00')];
    mount(fixture().adapter, on, period, { series: [currentDay], compareSeries: [previousDay] });
    fireEvent.click(await screen.findByText('fake-brush'));
    expect(summary().textContent).toContain('2026-10-15 20:00');
    fireEvent.click(within(summary()).getByRole('button', { name: '분석 구간으로 적용' }));
    expect(within(summary()).getByRole('group', { name: '구간 적용 확인' }).textContent).toContain('2026-10-15 20:00:00');
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    expect(summary().textContent).not.toContain('2026-10-15');
    const confirmRow = within(summary()).getByRole('group', { name: '구간 적용 확인' });
    expect(confirmRow.textContent).toContain('2026-10-16 16:00:00 → 2026-10-16 19:00:00');
    expect(confirmRow.textContent).not.toContain('2026-10-15');
    fireEvent.click(within(confirmRow).getByRole('button', { name: '적용' }));
    const query = new URLSearchParams(window.location.search);
    expect(query.get('from')).toBe('2026-10-16T16:00:00');
    expect(query.get('to')).toBe('2026-10-16T19:00:00');
    expect(window.location.search).not.toContain('2026-10-15');
  });
});

it('centres the annotation input and both actions in the same 32px row', async () => {
  mount(fixture().adapter, on);
  fireEvent.click(await screen.findByText('fake-brush'));
  fireEvent.click(screen.getByRole('button', { name: '주석' }));
  const input = screen.getByRole('textbox', { name: '주석 내용' });
  const row = input.parentElement!;
  expect(row).toHaveClass('flex', 'items-center');
  expect(input).toHaveClass('h-8');
  for (const button of within(row).getAllByRole('button')) {
    expect(button).toHaveClass('h-8');
  }
  expect(within(row).getByRole('button', { name: '저장' })).toBeVisible();
  expect(within(row).getByRole('button', { name: '취소' })).toBeVisible();
  expect(input).toHaveFocus();
});

describe('author-only annotation delete (#399, ADR-0041)', () => {
  const note = (id: string, text: string, mine: boolean, over: Partial<ChartAnnotation> = {}): ChartAnnotation =>
    ({ id, chartId: 'chart-1', scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00', text, at: '2026-09-29T09:00', mine, ...over });

  it.each([
    ['chart ID', 'chart-2', 'category'],
    ['axis', 'chart-1', 'time'],
  ] as const)('keeps the annotation draft and range when only the %s changes (#3609)', async (_change, nextChartId, nextAxis) => {
    const f = fixture();
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&from=2026-09-01T00:00:00&to=2026-09-03T00:00:00');
    const tree = (chartId: string, xType: 'category' | 'time') => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
      <AnalysisChartFrame chartId={chartId} title="Chart" series={series} unit="ea" xType={xType} />
    </PlatformProvider></I18nProvider>;
    const view = render(tree('chart-1', 'category'));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '시작과 끝으로 구간 선택' })).getByRole('button', { name: '선택' }));
    fireEvent.click(screen.getByRole('button', { name: '주석' }));
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: 'Keep this draft' } });
    view.rerender(tree(nextChartId, nextAxis));
    expect(screen.getByRole('region', { name: '선택 요약' })).toBeVisible();
    expect(screen.getByLabelText('주석 내용')).toHaveValue('Keep this draft');
  });

  it('keeps a pending delete when the annotation query changes within the same Context (#3609)', async () => {
    const f = fixture();
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const { result, rerender } = renderHook((chartId: string) => useAnnotationEditor({
      chartId, scopeId: 'MEM', canAnnotate: true, contextKey: 'current',
    }), {
      initialProps: 'chart-1',
      wrapper: ({ children }) => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>,
    });
    await act(async () => { result.current.startDelete('x1'); });
    rerender('chart-2');
    expect(result.current.pendingDelete).toBe('x1');
  });

  function mountSwitchableChart(adapter: PlatformAdapter) {
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const tree = (chartId: string) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <ToastProbe />
      <AnalysisChartFrame chartId={chartId} title="Chart" series={series} unit="ea" />
    </PlatformProvider></I18nProvider>;
    const view = render(tree('chart-1'));
    return (chartId: string) => view.rerender(tree(chartId));
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  it('refreshes after delete even while an earlier list is pending (#4368)', async () => {
    const f = fixture();
    const first = note('x1', 'Deleted note', true);
    f.rows.push(first, note('x2', 'Next note', true), note('x3', 'Other chart note', true, { chartId: 'chart-2' }));
    const stale = deferred<void>();
    const deletion = deferred<void>();
    const listRows = f.list.getMockImplementation()!;
    const deleteRow = f.del.getMockImplementation()!;
    const switchChart = mountSwitchableChart(f.adapter);
    await screen.findByRole('button', { name: '삭제: Deleted note' });
    switchChart('chart-2');
    await screen.findByRole('button', { name: '삭제: Other chart note' });

    f.list.mockImplementationOnce(async ref => {
      const snapshot = await listRows(ref);
      await stale.promise;
      return snapshot;
    });
    switchChart('chart-1');
    await waitFor(() => expect(f.list).toHaveBeenCalledTimes(3));
    f.del.mockImplementationOnce(ref => deletion.promise.then(() => deleteRow(ref)));
    fireEvent.click(screen.getByRole('button', { name: '삭제: Deleted note' }));
    const confirm = screen.getByRole('button', { name: '삭제 확정' });
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    expect(f.del).toHaveBeenCalledExactlyOnceWith({ chartId: 'chart-1', scopeId: 'MEM', id: first.id });

    await act(async () => { deletion.resolve(); });
    expect.soft(f.list).toHaveBeenCalledTimes(4);
    await act(async () => { stale.resolve(); });
    await settleQueries();
    expect.soft(f.list.mock.calls.map(([ref]) => ref.chartId)).toEqual(['chart-1', 'chart-2', 'chart-1', 'chart-1']);
    expect.soft(screen.queryByText(/: Deleted note/)).toBeNull();
    expect.soft(screen.queryByRole('group', { name: '삭제 확인: Deleted note' })).toBeNull();
    const next = screen.getByRole('button', { name: '삭제: Next note' });
    expect.soft(next).toHaveFocus();
    fireEvent.click(next);
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: Next note' })).getByRole('button', { name: '삭제 확정' }));
    expect.soft(f.del).toHaveBeenNthCalledWith(2, { chartId: 'chart-1', scopeId: 'MEM', id: 'x2' });
    await act(async () => {});
  });

  it('keeps the same chart and Scope isolated across session generations in one Provider (#4368)', async () => {
    const old = fixture();
    const current = fixture();
    old.rows.push(note('old', 'Old session note', true));
    current.rows.push(note('current', 'Current session note', true));
    const deletion = deferred<void>();
    const oldRead = deferred<void>();
    const deleteRow = old.del.getMockImplementation()!;
    old.del.mockImplementationOnce(ref => deletion.promise.then(() => deleteRow(ref)));
    const oldList = old.list.getMockImplementation()!;
    old.list.mockImplementationOnce(oldList).mockImplementationOnce(async ref => {
      const snapshot = await oldList(ref);
      await oldRead.promise;
      return snapshot;
    });
    const currentSession = testSession(['platform:view', 'analytics:view'], { user: { id: 'current-user' } });
    const currentAdapter = testAdapter({ ...current.adapter, session: () => currentSession });
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const tree = (adapter: PlatformAdapter) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="chart-1" title="Writer" series={series} unit="ea" />
      <AnalysisChartFrame chartId="chart-1" title="Observer" series={series} unit="ea" />
    </PlatformProvider></I18nProvider>;
    const view = render(tree(old.adapter));
    const writer = within(screen.getByRole('region', { name: 'Writer' }));
    fireEvent.click(await writer.findByRole('button', { name: '삭제: Old session note' }));
    fireEvent.click(writer.getByRole('button', { name: '삭제 확정' }));
    expect(old.del).toHaveBeenCalledTimes(1);
    expect(old.list).toHaveBeenCalledTimes(2);

    view.rerender(tree(currentAdapter));
    expect(screen.queryByText(/: Old session note/)).toBeNull();
    // Each chart reads on its own, so the two notes may arrive in separate commits.
    await waitFor(() => expect(screen.getAllByRole('button', { name: '삭제: Current session note' })).toHaveLength(2));
    expect(screen.queryByText(/: Old session note/)).toBeNull();
    await act(async () => { deletion.resolve(); oldRead.resolve(); });
    await settleQueries();

    expect(current.list).toHaveBeenCalledTimes(2);
    expect(old.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/: Old session note/)).toBeNull();
    expect(screen.getAllByRole('button', { name: '삭제: Current session note' })).toHaveLength(2);
  });

  it.each(['save', 'delete'] as const)('refreshes only observers of the submitted target after %s and a chart switch (#4368)', async operation => {
    const f = fixture();
    const otherSession = fixture();
    f.rows.push(note('x1', 'Shared note', true), note('x2', 'Other Scope note', true, { scopeId: 'FDRY' }));
    otherSession.rows.push(note('s1', 'Other session note', true));
    const write = deferred<void>();
    const saveRow = f.save.getMockImplementation()!;
    const deleteRow = f.del.getMockImplementation()!;
    f.save.mockImplementationOnce(input => write.promise.then(() => saveRow(input)));
    f.del.mockImplementationOnce(ref => write.promise.then(() => deleteRow(ref)));
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&from=2026-09-01T00:00:00&to=2026-09-03T00:00:00');
    const tree = (chartId: string) => <I18nProvider>
      <PlatformProvider adapter={f.adapter} registry={registry}>
        <AnalysisChartFrame chartId={chartId} title="Writer" series={series} unit="ea" xType="time" />
        <AnalysisChartFrame chartId="chart-1" title="Observer" series={series} unit="ea" xType="category" />
        <PaneScreenProvider paneId="scope-pane" screen={{ menuId: 'home', params: {}, query: '?v=1&scopeId=FDRY' }} onChange={() => {}} onLeave={() => {}}>
          <AnalysisChartFrame chartId="chart-1" title="Other Scope" series={series} unit="ea" />
        </PaneScreenProvider>
      </PlatformProvider>
      <PlatformProvider adapter={otherSession.adapter} registry={registry}>
        <AnalysisChartFrame chartId="chart-1" title="Other session" series={series} unit="ea" />
      </PlatformProvider>
    </I18nProvider>;
    const view = render(tree('chart-1'));
    const chart = (name: string) => within(screen.getByRole('region', { name }));
    const writer = chart('Writer');
    const observer = chart('Observer');
    await writer.findByRole('button', { name: '삭제: Shared note' });
    await observer.findByRole('button', { name: '삭제: Shared note' });
    await chart('Other Scope').findByRole('button', { name: '삭제: Other Scope note' });
    await chart('Other session').findByRole('button', { name: '삭제: Other session note' });
    expect(f.list).toHaveBeenCalledTimes(3);
    expect(otherSession.list).toHaveBeenCalledTimes(1);

    fireEvent.click(observer.getByRole('button', { name: '삭제: Shared note' }));
    expect(writer.queryByRole('button', { name: '삭제 확정' })).toBeNull();
    fireEvent.click(observer.getByRole('button', { name: '취소' }));
    if (operation === 'save') {
      fireEvent.click(writer.getByText('fake-brush'));
      fireEvent.click(writer.getByRole('button', { name: '주석' }));
      fireEvent.change(writer.getByLabelText('주석 내용'), { target: { value: 'New shared note' } });
      fireEvent.click(writer.getByRole('button', { name: '저장' }));
      expect(f.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chartId: 'chart-1', scopeId: 'MEM' }));
    } else {
      fireEvent.click(writer.getByRole('button', { name: '삭제: Shared note' }));
      fireEvent.click(writer.getByRole('button', { name: '삭제 확정' }));
      expect(f.del).toHaveBeenCalledExactlyOnceWith({ chartId: 'chart-1', scopeId: 'MEM', id: 'x1' });
      expect(observer.queryByRole('button', { name: '삭제 확정' })).toBeNull();
    }
    view.rerender(tree('chart-2'));
    await waitFor(() => expect(f.list).toHaveBeenCalledTimes(4));
    await act(async () => { write.resolve(); });

    expect.soft(f.list.mock.calls.slice(4).map(([ref]) => ref)).toEqual([
      { chartId: 'chart-1', scopeId: 'MEM', axisKind: 'category', from: undefined, to: undefined },
    ]);
    if (operation === 'save') expect(await observer.findByText(/: New shared note/)).toBeVisible();
    else await waitFor(() => expect(observer.queryByText(/: Shared note/)).toBeNull());
    expect(writer.queryByText(/: (New shared note|Shared note)/)).toBeNull();
    expect(chart('Other Scope').getByText(/: Other Scope note/)).toBeVisible();
    expect(chart('Other session').getByText(/: Other session note/)).toBeVisible();
    expect(otherSession.list).toHaveBeenCalledTimes(1);
  });

  it.each(['save', 'delete'] as const)('supersedes an overlapping %s refresh when the second write succeeds (#4368)', async first => {
    const f = fixture();
    f.rows.push(note('x1', 'Deleted note', true));
    const saving = deferred<void>();
    const deleting = deferred<void>();
    const firstRefresh = deferred<void>();
    const listRows = f.list.getMockImplementation()!;
    const saveRow = f.save.getMockImplementation()!;
    const deleteRow = f.del.getMockImplementation()!;
    f.save.mockImplementationOnce(input => saving.promise.then(() => saveRow(input)));
    f.del.mockImplementationOnce(ref => deleting.promise.then(() => deleteRow(ref)));
    mount(f.adapter, on);
    await screen.findByRole('button', { name: '삭제: Deleted note' });
    await brushAndOpenNote();
    fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: 'Saved note' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.click(screen.getByRole('button', { name: '삭제: Deleted note' }));
    fireEvent.click(screen.getByRole('button', { name: '삭제 확정' }));
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.del).toHaveBeenCalledTimes(1);
    f.list.mockImplementationOnce(async ref => {
      const snapshot = await listRows(ref);
      await firstRefresh.promise;
      return snapshot;
    });

    const [firstWrite, secondWrite] = first === 'save' ? [saving, deleting] : [deleting, saving];
    await act(async () => { firstWrite.resolve(); });
    await waitFor(() => expect(f.list).toHaveBeenCalledTimes(2));
    await act(async () => { secondWrite.resolve(); });
    expect.soft(f.list).toHaveBeenCalledTimes(3);
    await act(async () => { firstRefresh.resolve(); });
    await settleQueries();
    expect.soft(screen.queryByText(/: Deleted note/)).toBeNull();
    expect(await screen.findByText(/: Saved note/)).toBeVisible();
  });

  it('keeps the next chart’s confirmation and focus when the previous chart’s delete rejects (#3633)', async () => {
    const f = fixture();
    f.rows.push(note('x1', 'First chart note', true), note('x2', 'Second chart note', true, { chartId: 'chart-2' }));
    const deletion = deferred<ApiResponse<{ id: string }>>();
    const finishSecondDelete = deferred<void>();
    const deleteRow = f.del.getMockImplementation()!;
    f.del.mockReturnValueOnce(deletion.promise)
      .mockImplementationOnce(ref => finishSecondDelete.promise.then(() => deleteRow(ref)));
    const switchChart = mountSwitchableChart(f.adapter);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: First chart note' }));
    fireEvent.click(screen.getByRole('button', { name: '삭제 확정' }));
    expect(f.del).toHaveBeenCalledExactlyOnceWith({ chartId: 'chart-1', scopeId: 'MEM', id: 'x1' });

    switchChart('chart-2');
    fireEvent.click(await screen.findByRole('button', { name: '삭제: Second chart note' }));
    const group = screen.getByRole('group', { name: '삭제 확인: Second chart note' });
    const confirm = within(group).getByRole('button', { name: '삭제 확정' });
    expect.soft(confirm).not.toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    expect.soft(f.del).toHaveBeenNthCalledWith(2, { chartId: 'chart-2', scopeId: 'MEM', id: 'x2' });

    await act(async () => { deletion.reject(new Error('Synthetic rejection')); });
    expect.soft(group).toBeInTheDocument();
    expect.soft(confirm).toHaveFocus();
    expect.soft(confirm).toHaveAttribute('aria-disabled', 'true');
    expect.soft(screen.queryByText('주석을 삭제하지 못했습니다.')).toBeNull();
    await act(async () => { finishSecondDelete.resolve(); });
    await waitFor(() => expect(screen.queryByText(/Second chart note/)).toBeNull());
    expect(screen.getByRole('button', { name: '구간 선택' })).toHaveFocus();
  });

  it.each([['B', 'chart-2'], ['A after returning from B', 'chart-1']])(
    'keeps the draft, focus and active save on %s when the original save succeeds (#3633)',
    async (_destination, chartId) => {
      const f = fixture();
      f.rows.push(note('x2', 'Second chart note', false, { chartId: 'chart-2' }));
      const originalSave = deferred<ApiResponse<ChartAnnotation>>();
      const nextSave = deferred<ApiResponse<ChartAnnotation>>();
      f.save.mockReturnValueOnce(originalSave.promise).mockReturnValueOnce(nextSave.promise);
      const switchChart = mountSwitchableChart(f.adapter);
      await brushAndOpenNote();
      const input = screen.getByRole('textbox', { name: '주석 내용' });
      const submit = screen.getByRole('button', { name: '저장' });
      fireEvent.change(input, { target: { value: 'Original draft' } });
      fireEvent.click(submit);
      expect(f.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        chartId: 'chart-1', scopeId: 'MEM', text: 'Original draft',
      }));

      switchChart('chart-2');
      await screen.findByText(/Second chart note/);
      if (chartId === 'chart-1') {
        await act(async () => { switchChart(chartId); });
      }
      expect(input).toHaveValue('Original draft');
      expect.soft(submit).toBeEnabled();
      fireEvent.change(input, { target: { value: 'Current draft' } });
      fireEvent.click(submit);
      expect.soft(f.save).toHaveBeenNthCalledWith(2, expect.objectContaining({
        chartId, scopeId: 'MEM', text: 'Current draft',
      }));
      expect(submit).toHaveAttribute('aria-disabled', 'true');
      input.focus();

      const readsBeforeCompletion = f.list.mock.calls.length;
      const saved = note('x1', 'Original draft', true);
      f.rows.push(saved);
      await act(async () => { originalSave.resolve({ ...envelope, outcome: 'ok', data: saved }); });
      expect.soft(screen.queryByRole('textbox', { name: '주석 내용' })).toBe(input);
      expect(input).toHaveValue('Current draft');
      expect.soft(input).toHaveFocus();
      expect.soft(submit).toHaveAttribute('aria-disabled', 'true');
      expect.soft(screen.queryByText('주석을 저장했습니다.')).toBeNull();
      if (chartId === 'chart-1') {
        expect(await screen.findByText(/: Original draft/)).toBeVisible();
      } else {
        expect(f.list).toHaveBeenCalledTimes(readsBeforeCompletion);
        switchChart('chart-1');
        expect(await screen.findByText(/: Original draft/)).toBeVisible();
      }
      await act(async () => { nextSave.resolve(none_('forbidden')); });
    },
  );

  it.each(['delete', 'save'] as const)('finishes a pending annotation %s while Suspense hides the Frame (#3609)', async operation => {
    const f = fixture();
    f.rows.push(note('x1', 'Existing note', true));
    let finish!: () => void;
    if (operation === 'delete') {
      f.del.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(none_('forbidden')); }));
    } else {
      const save = f.save.getMockImplementation()!;
      f.save.mockImplementationOnce(input => new Promise(resolve => { finish = () => resolve(save(input)); }));
    }
    const blocked = new Promise<never>(() => {});
    function Pause({ hidden }: { hidden: boolean }) {
      if (hidden) use(blocked);
      return null;
    }
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const tree = (hidden: boolean) => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>
      <ToastProbe />
      <Suspense fallback={<div>Chart temporarily hidden</div>}>
        <AnalysisChartFrame chartId="chart-1" title="Chart" series={series} unit="ea" />
        <Pause hidden={hidden} />
      </Suspense>
    </PlatformProvider></I18nProvider>;
    const view = render(tree(false));
    const deleteButton = () => screen.getByRole('button', { name: '삭제: Existing note' });
    if (operation === 'delete') {
      fireEvent.click(await screen.findByRole('button', { name: '삭제: Existing note' }));
      fireEvent.click(screen.getByRole('button', { name: '삭제 확정' }));
      expect(f.del).toHaveBeenCalledTimes(1);
    } else {
      await brushAndOpenNote();
      fireEvent.change(screen.getByLabelText('주석 내용'), { target: { value: 'Saved while hidden' } });
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      expect(f.save).toHaveBeenCalledTimes(1);
    }
    view.rerender(tree(true));
    expect(screen.getByText('Chart temporarily hidden')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Chart' })).toBeNull();
    await act(async () => { finish(); });
    view.rerender(tree(false));
    if (operation === 'delete') {
      expect(screen.getByText('주석을 삭제하지 못했습니다.')).toBeVisible();
      expect(deleteButton()).toBeEnabled();
      fireEvent.click(deleteButton());
      expect(screen.getByRole('button', { name: '삭제 확정' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: '취소' }));
      expect(deleteButton()).toBeEnabled();
    } else {
      expect(screen.getByText('주석을 저장했습니다.')).toBeVisible();
      expect(screen.queryByLabelText('주석 내용')).toBeNull();
    }
  });

  it('reads empty annotation work in the first render of a new Context on the same chart and Scope', async () => {
    const f = fixture();
    const registry = registryWith(on);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const renders: (string | null)[][] = [];
    const { result, rerender } = renderHook((contextKey: string) => {
      const args = { chartId: 'chart-1', scopeId: 'MEM', canAnnotate: true, contextKey };
      const editor = useAnnotationEditor(args);
      renders.push([editor.note, editor.pendingDelete]);
      return editor;
    }, {
      initialProps: 'before',
      wrapper: ({ children }) => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>,
    });
    await act(async () => {
      result.current.openEditor();
      result.current.startDelete('x1');
    });
    expect(renders.at(-1)).toEqual(['', 'x1']);
    renders.length = 0;
    rerender('after');
    expect(renders[0]).toEqual([null, null]);
  });

  it('focuses the panel Annotate button after deleting the final own note with More closed', async () => {
    const f = fixture();
    f.rows.push(note('x1', 'Last own note', true));
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={f.adapter} registry={registryWith(on)}><InWorkspacePanelProvider value>
      <AnalysisChartFrame chartId="chart-1" title="Chart" series={series} unit="ea" size="fill" />
    </InWorkspacePanelProvider></PlatformProvider></I18nProvider>);
    await screen.findByRole('button', { name: '삭제: Last own note' });
    fireEvent.click(screen.getByText('fake-brush'));
    const toolbar = screen.getByRole('toolbar', { name: '차트 동작' });
    expect(within(toolbar).getByRole('button', { name: '주석' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '삭제: Last own note' }));
    const confirm = within(screen.getByRole('group', { name: '삭제 확인: Last own note' })).getByRole('button', { name: '삭제 확정' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('button', { name: '삭제: Last own note' })).toBeNull());
    const annotate = await screen.findByRole('button', { name: '주석' });
    expect(within(toolbar).getByRole('button', { name: '주석' })).toBe(annotate);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(annotate).toHaveFocus());
  });

  it('draws a delete button only on the viewer’s own notes, named after the note without the Annotate word', async () => {
    const f = fixture();
    f.rows.push(note('x1', '내 메모', true), note('x2', '남의 메모', false));
    mount(f.adapter, on);
    const mineButton = await screen.findByRole('button', { name: '삭제: 내 메모' });
    expect(mineButton).toBeTruthy();
    expect(screen.queryByRole('button', { name: /삭제: 남의 메모/ })).toBeNull();
    // The annotate control keeps its exact name: a substring query for it must still resolve to one button.
    expect(screen.getAllByRole('button', { name: '주석' })).toHaveLength(1);
  });

  it('asks once in the page, then deletes, refetches and says so; cancel keeps the note and its button focused', async () => {
    const f = fixture();
    f.rows.push(note('x1', '내 메모', true));
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 내 메모' }));
    expect(f.del).not.toHaveBeenCalled();
    const group = screen.getByRole('group', { name: '삭제 확인: 내 메모' });
    fireEvent.click(within(group).getByRole('button', { name: '취소' }));
    expect(f.del).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제: 내 메모' })));
    fireEvent.click(screen.getByRole('button', { name: '삭제: 내 메모' }));
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 내 메모' })).getByRole('button', { name: '삭제 확정' }));
    await waitFor(() => expect(f.del).toHaveBeenCalledWith({ chartId: 'chart-1', scopeId: 'MEM', id: 'x1' }));
    await waitFor(() => expect(screen.queryByText(/내 메모/)).toBeNull());
  });

  it('moves focus to the next own note’s delete button after a delete, else to the chart toolbar', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫째', true), note('x2', '남의', false), note('x3', '셋째', true));
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 첫째' }));
    const confirm = within(screen.getByRole('group', { name: '삭제 확인: 첫째' })).getByRole('button', { name: '삭제 확정' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제: 셋째' })));
    fireEvent.click(screen.getByRole('button', { name: '삭제: 셋째' }));
    fireEvent.click(await screen.findByText('삭제 확정'));
    await screen.findByText('주석을 삭제했습니다.');
    await waitFor(() => expect(screen.queryByText(/셋째/)).toBeNull());
    // Annotate is disabled without a brushed range, so the chart's next control (Brush) takes focus.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '구간 선택' })));
  });

  it('does not steal focus the user already moved away from the confirm row', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫째', true), note('x3', '셋째', true));
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 첫째' }));
    const confirm = within(screen.getByRole('group', { name: '삭제 확인: 첫째' })).getByRole('button', { name: '삭제 확정' });
    confirm.focus();
    fireEvent.click(confirm);
    const elsewhere = screen.getByRole('button', { name: '내보내기' });
    elsewhere.focus();
    await waitFor(() => expect(f.del).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/첫째/)).toBeNull());
    expect(document.activeElement).toBe(elsewhere);
  });

  it('keeps the note and says so when the server refuses the delete', async () => {
    const f = fixture();
    f.rows.push(note('x1', '내 메모', true));
    f.del.mockResolvedValueOnce({ ...envelope, outcome: 'forbidden', message: 'Only the author can delete a note' });
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 내 메모' }));
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 내 메모' })).getByRole('button', { name: '삭제 확정' }));
    expect(await screen.findByText('주석을 삭제하지 못했습니다.')).toBeTruthy();
    expect(screen.queryByText(/Only the author/)).toBeNull();
    expect(await screen.findByRole('button', { name: '삭제: 내 메모' })).toBeTruthy();
    expect(screen.getByText(/내 메모/)).toBeTruthy();
  });

  it('staggers the labels of notes over the same range and truncates them to their area', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫 메모', true), note('x2', '둘째 메모는 아주 길다'.repeat(8), false), note('x3', '떨어진 메모', false, { from: '2026-09-01T00:00:00', to: '2026-09-01T00:00:00' }));
    mount(f.adapter, on);
    await screen.findByText(/첫 메모/);
    const areas = (plottedSeries.find(s => s.markArea)?.markArea?.data ?? []) as unknown as [{ label?: { offset?: [number, number]; width?: number; overflow?: string } }, unknown][];
    const labels = areas.map(([start]) => start.label);
    expect(labels.map(l => l?.offset?.[1])).toEqual([0, 14, 28]);
    for (const l of labels) { expect(l?.overflow).toBe('truncate'); expect(l?.width).toBeGreaterThan(0); }
  });

  const labelWidths = () => ((plottedSeries.find(s => s.markArea)?.markArea?.data ?? []) as unknown as [{ label?: { width?: number } }, unknown][]).map(([start]) => start.label?.width);
  const plotInstance = (width: number) => ({ getWidth: () => width, dispatchAction: () => {} }) as never;

  // F2: a Context change resets the whole delete operation, so the frame stays usable while still mounted.
  it('lets the next delete run after a Context change lands between the accepted delete and the refetch', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫째', true), note('x2', '둘째', true));
    mount(f.adapter, on);
    await screen.findByRole('button', { name: '삭제: 첫째' });
    let release: () => void = () => {};
    f.list.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ ...envelope, outcome: 'ok', data: { items: f.rows.filter(r => r.chartId === 'chart-1' && r.scopeId === 'MEM') } });
    }));
    fireEvent.click(screen.getByRole('button', { name: '삭제: 첫째' }));
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 첫째' })).getByRole('button', { name: '삭제 확정' }));
    await screen.findByText('주석을 삭제했습니다.');
    fireEvent.click(screen.getByRole('button', { name: 'to-photo' }));
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByText(/첫째/)).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 둘째' }));
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 둘째' })).getByRole('button', { name: '삭제 확정' }));
    await waitFor(() => expect(f.del).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/둘째/)).toBeNull());
  });

  it('ignores a delete that finishes after the Context changed', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫째', true));
    let finish: () => void = () => {};
    f.del.mockImplementationOnce(async () => { await new Promise<void>(resolve => { finish = resolve; }); return { ...envelope, outcome: 'ok', data: { id: 'x1' } }; });
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 첫째' }));
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 첫째' })).getByRole('button', { name: '삭제 확정' }));
    fireEvent.click(screen.getByRole('button', { name: 'to-photo' }));
    await act(async () => { finish(); });
    expect(screen.queryByText('주석을 삭제했습니다.')).toBeNull();
    // R2: the server removed the note, so the list reloads even though the toast and focus move are skipped.
    await waitFor(() => expect(f.list).toHaveBeenCalledTimes(2));
  });

  // #822: a vertical category plot without notes has no width-dependent layout.
  it('keeps the same option object when a vertical category plot without notes is resized', async () => {
    const f = fixture();
    mount(f.adapter, on, '/?v=1&scopeId=MEM', { frame: { xType: 'category' } });
    await screen.findByRole('button', { name: '구간 선택' });
    act(() => plotProps?.onReady?.(plotInstance(640)));
    const before = plotProps?.option;
    act(() => plotProps?.onResize?.(320));
    act(() => plotProps?.onResize?.(480));
    expect(plotProps?.option).toBe(before);
  });

  it('thins time-axis ticks as a plot without notes narrows', async () => {
    const points: ChartSeries['points'] = Array.from({ length: 24 }, (_, hour) => [
      `2026-09-01T${String(hour).padStart(2, '0')}:00:00`, 1,
    ]);
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM', { series: [{ ...itemAt(series, 0), points }] });
    await screen.findByRole('img');
    const tickCount = () => (plotProps?.option?.xAxis as { axisTick: { customValues: number[] } }).axisTick.customValues.length;
    act(() => plotProps?.onReady?.(plotInstance(1100)));
    expect(tickCount()).toBe(12);
    act(() => plotProps?.onResize?.(320));
    expect(tickCount()).toBe(4);
    // #822: a resize inside one 64px step keeps the option object.
    const before = plotProps?.option;
    act(() => plotProps?.onResize?.(330));
    expect(plotProps?.option).toBe(before);
  });

  // #914 C1: a horizontal stacked row-pitch chart without notes (the HW Time drawer) still budgets ticks from its measured width.
  describe('horizontal value-axis ticks follow the measured width', () => {
    const bars: ChartSeries[] = [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['R1', 800], ['R2', 20]] }, { id: 'b', name: 'B', color: 'chart-green', kind: 'bar', points: [['R1', 100], ['R2', 200]] }];
    const mountBars = async () => {
      mount(fixture().adapter, off, '/?v=1&scopeId=MEM', { series: bars, compareSeries: [], frame: { xType: 'category', orientation: 'horizontal', stacked: true, horizontal: { rowPitch: 26 } } });
      await screen.findByRole('img');
    };
    const xAxis = () => (plotProps?.option as unknown as { xAxis: { splitNumber?: number; axisLabel?: { hideOverlap?: boolean } } }).xAxis;
    it('thins ticks and hides touching labels at a narrow width', async () => {
      await mountBars();
      act(() => plotProps?.onReady?.(plotInstance(300)));
      expect(xAxis().splitNumber).toBeLessThanOrEqual(4);
      expect(xAxis().axisLabel?.hideOverlap).toBe(true);
    });
    it('keeps the default ticks at a wide width', async () => {
      await mountBars();
      act(() => plotProps?.onReady?.(plotInstance(900)));
      expect(xAxis().splitNumber).toBeUndefined();
      expect(xAxis().axisLabel?.hideOverlap).toBeUndefined();
    });
    it('keeps the option object while a resize stays inside one budget step', async () => {
      await mountBars();
      act(() => plotProps?.onReady?.(plotInstance(300)));
      const before = plotProps?.option;
      act(() => plotProps?.onResize?.(310));
      expect(plotProps?.option).toBe(before);
      act(() => plotProps?.onResize?.(900));
      expect(plotProps?.option).not.toBe(before);
    });
  });

  // F3: the label budget follows the plot width, with no other chart interaction.
  it('recomputes the label widths when the plot narrows', async () => {
    const f = fixture();
    f.rows.push(note('x1', '긴 주석 '.repeat(20), false));
    mount(f.adapter, on);
    await screen.findByText(/긴 주석/);
    act(() => plotProps?.onReady?.(plotInstance(640)));
    const wide = labelWidths()[0]!;
    act(() => plotProps?.onResize?.(320));
    const narrow = labelWidths()[0]!;
    expect(wide).toBe(568);
    expect(narrow).toBe(248);
  });

  // F4: static label work is cached across unrelated renders and skipped without notes.
  it('does not redo the overlap pass for renders that change no note, and skips it without notes', async () => {
    const calls = vi.mocked(assignNoteLevels);
    calls.mockClear();
    const none = fixture();
    mount(none.adapter, on);
    await screen.findByRole('button', { name: '구간 선택' });
    expect(calls).not.toHaveBeenCalled();
    cleanup();
    const f = fixture();
    f.rows.push(note('x1', '내 메모', true), note('x2', '둘째', true));
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 내 메모' }));
    const settledCalls = calls.mock.calls.length;
    expect(settledCalls).toBeGreaterThan(0);
    fireEvent.click(within(screen.getByRole('group', { name: '삭제 확인: 내 메모' })).getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByText('fake-brush'));
    fireEvent.click(await screen.findByRole('button', { name: '주석' }));
    expect(calls.mock.calls.length).toBe(settledCalls);
  });

  // F5: a blur that lands on body is a real focus departure.
  it('does not pull focus back after the user blurred the confirm button to the page', async () => {
    const f = fixture();
    f.rows.push(note('x1', '첫째', true), note('x3', '셋째', true));
    let finish: () => void = () => {};
    f.del.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      f.rows.splice(0, 1);
      return { ...envelope, outcome: 'ok', data: { id: 'x1' } };
    });
    mount(f.adapter, on);
    fireEvent.click(await screen.findByRole('button', { name: '삭제: 첫째' }));
    const confirm = within(screen.getByRole('group', { name: '삭제 확인: 첫째' })).getByRole('button', { name: '삭제 확정' });
    confirm.focus();
    fireEvent.click(confirm);
    confirm.blur();
    expect(document.activeElement).toBe(document.body);
    await act(async () => { finish(); });
    await waitFor(() => expect(screen.queryByText(/첫째/)).toBeNull());
    expect(document.activeElement).toBe(document.body);
  });
});


const sizeSession = testSession(['platform:view', 'analytics:view']);
const sizeAdapter = testAdapter({ session: () => sizeSession });
function sizedFrame(props: Partial<AnalysisChartFrameProps> = {}, context: React.ContextType<typeof AnalysisSectionContext> = null) {
  return <I18nProvider><PlatformProvider adapter={sizeAdapter} registry={registryWith(on)}>
    <AnalysisSectionContext.Provider value={context}><AnalysisChartFrame chartId="sized" title="Sized" unit="ea" series={series} compareSeries={compareSeries} {...frameOverrides(props)} /></AnalysisSectionContext.Provider>
  </PlatformProvider></I18nProvider>;
}
it.each([[undefined, 260], ['regular', 260], ['compact', 200], ['hero', 360]] as const)('uses %s frame plot height %s', async (size, height) => {
  render(sizedFrame({ size })); await screen.findByRole('img'); expect(plotProps?.height).toBe(height);
});
it.each([
  [{ kind: 'chart', density: 'compact' }, {}, 200, true],
  [{ kind: 'chart', density: 'compact', span: 'full' }, {}, 360, false],
  [{ kind: 'chart', density: 'compact' }, { size: 'regular' }, 260, false],
  [{ kind: 'chart', span: 'full' }, { size: 'compact' }, 200, true],
  [{ kind: 'chart', density: 'compact' }, { height: 333 }, 333, true],
  [{ kind: 'breakdown', density: 'compact' }, {}, 260, false],
] as const)('resolves frame context %j and overrides %j', async (context, props, height, compact) => {
  render(sizedFrame({ description: 'Details', ...props }, { title: 'Section', collapse() {}, ...context }));
  await screen.findByRole('img'); expect(plotProps?.height).toBe(height);
  const info = screen.getByRole('button', { name: '차트 설명' });
  expect(info).toHaveAccessibleDescription(compact ? /Details.*클릭으로 선택/ : /^클릭으로 선택/);
});
it('reveals compact string descriptions on keyboard focus and retains version and action names', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  render(sizedFrame({ size: 'compact', description: 'String details', metricVersion: 'v1', extraActions: <button>Custom action</button> }));
  await screen.findByRole('img'); const user = userEvent.setup(); await user.tab();
  expect(screen.getByRole('button', { name: '차트 설명' })).toHaveFocus();
  expect(await screen.findByRole('tooltip')).toHaveTextContent('String details');
  expect(screen.getByText(/Metric|지표 버전/)).toBeVisible();
  for (const name of ['비교', '주석', '내보내기', / 더보기$/, '구간 선택']) expect(screen.getByRole('button', { name })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: / 더보기$/ }));
  expect(within(screen.getByRole('dialog', { name: / 더보기 메뉴$/ })).getByRole('button', { name: 'Custom action' })).toBeVisible();
});
it('keeps compare, hidden series, brush selection, annotation draft and focus across size changes', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const f = fixture();
  const node = (size: 'regular' | 'compact') => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registryWith(on)}>
    <AnalysisChartFrame chartId="sized" title="Sized" unit="ea" series={series} compareSeries={compareSeries} size={size} />
  </PlatformProvider></I18nProvider>;
  const view = render(node('regular')); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '비교' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'S1' }));
  await brushAndOpenNote();
  const input = screen.getByRole('textbox'); fireEvent.change(input, { target: { value: 'Draft' } }); input.focus();
  view.rerender(node('compact'));
  expect(input).toHaveFocus(); expect(input).toHaveValue('Draft');
  expect(screen.getByRole('button', { name: '비교' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('checkbox', { name: 'S1' })).not.toBeChecked();
  const legend = screen.getByRole('group', { name: '범례' });
  for (const label of legend.querySelectorAll('label, strong')) expect(label).toHaveClass('text-xs');
});

it.each([undefined, 'Details', <em key="rich">Details</em>])('keeps frame version visible with description %j in every size', async description => {
  const view = render(sizedFrame({ description, metricVersion: 'v1' })); await screen.findByRole('img');
  expect(screen.getByText(/지표 버전/)).toBeVisible();
  if (description) expect(screen.getByText(/Details/)).toBeVisible();
  view.rerender(sizedFrame({ size: 'compact', description, metricVersion: 'v1', height: 321 }));
  expect(plotProps?.height).toBe(321);
  expect(screen.getByText(/지표 버전/)).toBeVisible();
  const info = screen.getByRole('button', { name: '차트 설명' });
  info.focus();
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip).toHaveTextContent('클릭으로 선택');
  if (description) expect(tooltip).toHaveTextContent('Details');
  if (description && typeof description !== 'string') expect(tooltip.querySelector('em')).toBeTruthy();
});
it('keeps a focused frame action and consumer actions mounted across size changes', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const props = { extraActions: <button>Custom</button>, selectionActions: () => <button>Selected custom</button> };
  const view = render(sizedFrame(props)); await screen.findByRole('img');
  fireEvent.click(screen.getByText('fake-brush'));
  const action = screen.getByRole('button', { name: 'Selected custom' }); action.focus();
  view.rerender(sizedFrame({ ...props, size: 'compact' }));
  expect(action).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: / 더보기$/ }));
  expect(within(screen.getByRole('dialog', { name: / 더보기 메뉴$/ })).getByRole('button', { name: 'Custom' })).toBeVisible();
});


it.each([['Export title', 'Export title'], [<strong>Rich title</strong>, 'sized']] as const)('exports applied context, metric version and unit with title %s', async (title, expectedTitle) => {
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:metadata'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&from=2026-10-01T00:00:00&to=2026-10-02T00:00:00');
    render(sizedFrame({ title, metricVersion: 'v2', unit: 'kg' }));
    fireEvent.click(await screen.findByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(itemAt(blobs, 0));
    });
    expect(text.split('\r\n')[0]).toBe(`# ${expectedTitle} · scopeId=MEM · from=2026-10-01T00:00:00 · to=2026-10-02T00:00:00 · metricVersion=v2 · unit=kg`);
    // The shared download helper releases the blob URL after the click settles (#2028 SHE-19).
    await vi.waitFor(() => expect(DownloadURL.revokeObjectURL).toHaveBeenCalledWith('blob:metadata'), { timeout: 2000 });
  } finally { vi.unstubAllGlobals(); }
});

describe('fill card: the start/end range form is on demand (ADR-0067 decision 21)', () => {
  const hour = (h: number) => `2026-10-16T${String(h).padStart(2, '0')}:00:00`;
  const hourly: ChartSeries = { id: 's1', name: 'S1', color: 'chart-blue', points: [16, 17, 18, 19, 20, 21, 22].map(h => [hour(h), 1] as [string, number]) };
  const period = '/?v=1&scopeId=MEM&from=2026-10-16T16:00:00&to=2026-10-16T23:00:00';
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  beforeAll(() => { HTMLElement.prototype.scrollIntoView = () => {}; });
  afterAll(() => { HTMLElement.prototype.scrollIntoView = originalScrollIntoView; });

  it('opens the quick ranges and start/end fields on demand for fill and fixed charts', async () => {
    mount(fixture().adapter, off, period, { series: [hourly], compareSeries: [], size: 'fill' });
    const toggle = await screen.findByRole('button', { name: '구간 선택' });
    expect(screen.queryByRole('region', { name: '선택 요약' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: '구간 시작' })).toBeNull();
    fireEvent.click(toggle);
    expect(await screen.findByRole('combobox', { name: '구간 시작' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole('combobox', { name: '구간 시작' })).toBeNull();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '1시간' }));
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toContain('선택 구간:');
    cleanup();
    mount(fixture().adapter, off, period, { series: [hourly], compareSeries: [] });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    expect(await screen.findByRole('combobox', { name: '구간 시작' })).toBeTruthy();
  });

  it('opening brush mode from the keyboard puts focus on the first field; a pointer click leaves it on the button', async () => {
    mount(fixture().adapter, off, period, { series: [hourly], compareSeries: [], size: 'fill' });
    const toggle = await screen.findByRole('button', { name: '구간 선택' });
    fireEvent.click(toggle, { detail: 1 });
    await screen.findByRole('combobox', { name: '구간 시작' });
    expect(document.activeElement).not.toBe(screen.getByRole('combobox', { name: '구간 시작' }));
    fireEvent.click(toggle, { detail: 1 });
    toggle.focus();
    await userEvent.setup().keyboard('{Enter}');
    const start = await screen.findByRole('combobox', { name: '구간 시작' });
    await waitFor(() => { expect(document.activeElement).toBe(start); });
  });
});

describe('valueFormat is read when the tooltip needs it (C2)', () => {
  it('a new valueFormat from the consumer takes effect without rebuilding the option', async () => {
    const formatter = () => (plotProps!.option as unknown as { tooltip: { valueFormatter: (value: number) => string } }).tooltip.valueFormatter(3);
    const { adapter } = fixture();
    const view = mount(adapter, off, '/?v=1&scopeId=MEM', { valueFormat: value => `A${value}` });
    await screen.findByRole('img');
    expect(formatter()).toBe('A3 ea');
    const optionBefore = plotProps!.option;
    view.rerender(<I18nProvider><PlatformProvider adapter={adapter} registry={registryWith(off)}>
      <SwitchScope />
      <SwitchRooms />
      <ToastProbe />
      <AnalysisChartFrame chartId="chart-1" title="Chart" series={series} compareSeries={compareSeries} unit="ea" valueFormat={value => `B${value}`} />
    </PlatformProvider></I18nProvider>);
    await waitFor(() => { expect(formatter()).toBe('B3 ea'); });
    expect(plotProps!.option).toBe(optionBefore);
  });
});

it.each([
  ['ko', 'time', '구간 선택을 켠 뒤 끌기'],
  ['ko', 'category', '구간 선택을 켠 뒤 끌기'],
  ['en', 'time', 'Turn on range selection, then drag'],
  ['en', 'category', 'Turn on range selection, then drag'],
] as const)('uses plain %s selection guidance for %s charts (#1995)', async (lang, xType, expected) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  try {
    mount(fixture().adapter, off, '/?v=1&scopeId=MEM&from=2026-09-01T00:00:00&to=2026-09-03T00:00:00', { frame: { xType } });
    expect(await screen.findByText(new RegExp(expected))).toBeTruthy();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it('offers keyboard zoom out and pan without clearing the selection (#2065)', async () => {
  mount(fixture().adapter, off);
  await screen.findByText('fake-brush');
  fireEvent.click(screen.getByText('fake-brush'));
  const zoom = () => (plotProps!.option as { dataZoom: { start: number; end: number }[] }).dataZoom[0];
  expect(screen.queryByRole('button', { name: '축소' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '확대' }));
  expect(zoom()).toMatchObject({ start: 25, end: 75 });
  fireEvent.click(screen.getByRole('button', { name: '왼쪽으로 이동' }));
  expect(zoom()).toMatchObject({ start: 0, end: 50 });
  fireEvent.click(screen.getByRole('button', { name: '오른쪽으로 이동' }));
  expect(zoom()).toMatchObject({ start: 25, end: 75 });
  fireEvent.click(screen.getByRole('button', { name: '축소' }));
  expect(zoom()).toMatchObject({ start: 0, end: 100 });
  expect(screen.queryByRole('button', { name: '축소' })).toBeNull();
  expect(screen.queryByRole('button', { name: '왼쪽으로 이동' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '확대' }));
  expect(screen.getByRole('button', { name: '분석 구간으로 적용' })).toBeTruthy();
});

it.each([['time', 'absent'], ['time', '2026-09-01T00:00:00Z'], ['time', '2026-02-30T00:00:00'], ['category', 'absent']] as const)('omits unresolved %s annotation geometry (%s), reports the count and keeps author deletion reachable', async (axis, coordinate) => {
  const f = fixture();
  const row = { id: 'bad', chartId: 'chart-1', scopeId: 'MEM', from: coordinate, to: coordinate, text: 'Unresolved note', at: '2026-09-29T10:00', mine: true };
  f.rows.push(row);
  const points: ChartSeries[] = axis === 'category' ? [{ ...itemAt(series, 0), points: [['Present', 1]] }] : series;
  mount(f.adapter, on, '/?v=1&scopeId=MEM&from=2026-09-01T00%3A00%3A00&to=2026-09-03T00%3A00%3A00', { series: points, frame: { xType: axis } });
  expect(await screen.findByText('현재 축이나 기간에 맞지 않는 주석 1개는 차트에서 제외했습니다.')).toBeVisible();
  expect(plottedSeries.flatMap(s => s.markArea?.data ?? [])).toHaveLength(0);
  expect(screen.getByText(/Unresolved note/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Unresolved note.*삭제|삭제.*Unresolved note/ })).toBeVisible();
  expect(f.list).toHaveBeenCalledWith(expect.objectContaining({ axisKind: axis, ...(axis === 'time' ? { from: '2026-09-01T00:00:00', to: '2026-09-03T00:00:00' } : {}) }), expect.anything());
});
it('does not draw annotations wholly outside the shown period', async () => {
  const f = fixture();
  f.rows.push({ id: 'outside', chartId: 'chart-1', scopeId: 'MEM', from: '2026-08-01T00:00:00', to: '2026-08-02T00:00:00', text: 'Outside note', at: '2026-09-29T10:00', mine: true });
  mount(f.adapter, on, '/?v=1&scopeId=MEM&from=2026-09-01T00%3A00%3A00&to=2026-09-03T00%3A00%3A00');
  expect(await screen.findByText('현재 축이나 기간에 맞지 않는 주석 1개는 차트에서 제외했습니다.')).toBeVisible();
  expect(plottedSeries.flatMap(s => s.markArea?.data ?? [])).toHaveLength(0);
});

it('keeps annotation geometry when current categories reverse', async () => {
  const f = fixture();
  f.rows.push({ id: 'reorder', chartId: 'chart-1', scopeId: 'MEM', from: 'A', to: 'B', text: 'Reordered note', at: '2026-09-29T10:00', mine: true });
  const registry = registryWith(on);
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const view = (labels: string[]) => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registry}><AnalysisChartFrame chartId="chart-1" title="Chart" unit="ea" xType="category" series={[{ ...itemAt(series, 0), points: labels.map(label => [label, 1]) }]} /></PlatformProvider></I18nProvider>;
  const mounted = render(view(['A', 'B']));
  await screen.findByText(/Reordered note/);
  mounted.rerender(view(['B', 'A']));
  await waitFor(() => expect(plottedSeries.flatMap(s => s.markArea?.data ?? [])).toHaveLength(1));
  const areas = plottedSeries.flatMap(s => s.markArea?.data ?? []);
  expect(areas[0]).toMatchObject([{ xAxis: 'B' }, { xAxis: 'A' }]);
  expect(screen.queryByText(/현재 축이나 기간에 맞지 않는 주석/)).toBeNull();
});
it.each([
  ['2026-08-31T00:00:00', '2026-09-01T00:00:00', false],
  ['2026-09-03T00:00:00', '2026-09-04T00:00:00', false],
  ['2026-08-31T00:00:00', '2026-09-02T00:00:00', true],
])('uses half-open returned annotation overlap %s–%s and keeps deletion', async (from, to, included) => {
  const f = fixture();
  f.rows.push({ id: 'boundary', chartId: 'chart-1', scopeId: 'MEM', from, to, text: 'Boundary note', at: '2026-09-29T10:00', mine: true });
  mount(f.adapter, on, '/?v=1&scopeId=MEM&from=2026-09-01T00%3A00%3A00&to=2026-09-03T00%3A00%3A00');
  await screen.findByText(/Boundary note/);
  expect(plottedSeries.flatMap(s => s.markArea?.data ?? [])).toHaveLength(included ? 1 : 0);
  expect(screen.queryByText(/현재 축이나 기간에 맞지 않는 주석 1개/ ) !== null).toBe(!included);
  expect(screen.getByRole('button', { name: /Boundary note.*삭제|삭제.*Boundary note/ })).toBeVisible();
});

describe('AnalysisChartFrame annotation editor focus recovery (#4819)', () => {
  it('returns focus to the annotate button after saving a note with Enter', async () => {
    const user = userEvent.setup();
    const f = fixture();
    mount(f.adapter, on);
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText('주석 내용')).toHaveFocus();
    await user.keyboard('PM 작업{Enter}');
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    await screen.findByText(/PM 작업/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '주석' })).toHaveFocus();
  });

  it('returns focus to the annotate button after cancelling a note with Enter', async () => {
    const user = userEvent.setup();
    const f = fixture();
    mount(f.adapter, on);
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    const cancel = screen.getByRole('button', { name: '취소' });
    cancel.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByLabelText('주석 내용')).toBeNull());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '주석' })).toHaveFocus();
  });

  it('does not steal focus moved elsewhere while saving a note', async () => {
    const user = userEvent.setup();
    const f = fixture();
    let resolveSave!: () => void;
    f.save.mockImplementationOnce(async input => {
      await new Promise<void>(resolve => { resolveSave = resolve; });
      const row: ChartAnnotation = { id: 'a1', chartId: input.chartId, scopeId: input.scopeId as string, from: input.from, to: input.to, text: input.text, at: '2026-09-29T10:00', mine: true };
      f.rows.push(row);
      return { ...envelope, outcome: 'ok', data: row };
    });
    mount(f.adapter, on);
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('PM 작업{Enter}');
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    const other = screen.getByRole('button', { name: 'to-photo' });
    other.focus();
    expect(other).toHaveFocus();
    await act(async () => { resolveSave(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(other).toHaveFocus();
  });

  it('moves focus to the chart plot when a prior result removes the focused note form', async () => {
    const user = userEvent.setup();
    const f = fixture();
    const ui = (state: 'current' | 'prior') => <I18nProvider><PlatformProvider adapter={f.adapter} registry={registryWith(on)}>
      <QueryPanelContentContext.Provider value={state}>
        <AnalysisChartFrame chartId="chart-1" title="Chart" unit="ms" series={series} compareSeries={compareSeries} />
      </QueryPanelContentContext.Provider>
    </PlatformProvider></I18nProvider>;
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const { rerender } = render(ui('current'));
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    const input = screen.getByLabelText('주석 내용');
    expect(input).toHaveFocus();
    rerender(ui('prior'));
    expect(screen.queryByLabelText('주석 내용')).toBeNull();
    expect(screen.queryByRole('button', { name: '주석' })).toBeNull();
    expect(screen.getByRole('button', { name: '구간 선택' })).toBeDisabled();
    const plot = document.querySelector<HTMLElement>('[data-chart-plot]');
    expect(plot).not.toBeNull();
    expect(plot).toHaveFocus();
  });

  it('keeps Save focusable via aria-disabled while saving on Enter, ignores a second Enter, and returns focus to Annotate', async () => {
    const user = userEvent.setup();
    const f = fixture();
    let resolveSave!: () => void;
    f.save.mockImplementationOnce(async input => {
      await new Promise<void>(resolve => { resolveSave = resolve; });
      const row: ChartAnnotation = { id: 'a1', chartId: input.chartId, scopeId: input.scopeId as string, from: input.from, to: input.to, text: input.text, at: '2026-09-29T10:00', mine: true };
      f.rows.push(row);
      return { ...envelope, outcome: 'ok', data: row };
    });
    mount(f.adapter, on);
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    await user.type(screen.getByLabelText('주석 내용'), 'PM 작업');
    const saveButton = screen.getByRole('button', { name: '저장' });
    saveButton.focus();
    expect(saveButton).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');
    expect(saveButton).toHaveClass('aria-disabled:opacity-50', 'aria-disabled:hover:bg-accent-primary');
    // A busy button stays a pointer target: a second mouse press must not move focus off it (#4819).
    expect(saveButton).not.toHaveClass('aria-disabled:pointer-events-none');
    await user.keyboard('{Enter}');
    expect(f.save).toHaveBeenCalledTimes(1);
    await act(async () => { resolveSave(); await new Promise(resolve => setTimeout(resolve, 20)); });
    await screen.findByText(/PM 작업/);
    expect(screen.getByRole('button', { name: '주석' })).toHaveFocus();
  });

  it('keeps focus on Save after a failed save started with Enter', async () => {
    const user = userEvent.setup();
    const f = fixture();
    let resolveSave!: () => void;
    f.save.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { resolveSave = resolve; });
      return { ...envelope, outcome: 'error' as const, data: null as unknown as ChartAnnotation };
    });
    mount(f.adapter, on);
    await user.click(await screen.findByText('fake-brush'));
    const annotate = await screen.findByRole('button', { name: '주석' });
    annotate.focus();
    await user.keyboard('{Enter}');
    await user.type(screen.getByLabelText('주석 내용'), 'PM 작업');
    const saveButton = screen.getByRole('button', { name: '저장' });
    saveButton.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(f.save).toHaveBeenCalledTimes(1));
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { resolveSave(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(saveButton).toBeInTheDocument();
    expect(saveButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(saveButton).toHaveFocus();
  });
});
