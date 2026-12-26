import { Profiler, type ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { parseDateTime } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession, ToastProbe } from '@ap/kernel/testing';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import * as imageActions from '../chartImageCopy';
import { exportRegistry } from './test-support';

type FrameOverrides = Partial<Extract<AnalysisChartFrameProps, { orientation?: 'vertical' }>>;

vi.mock('../EChartImpl', () => ({ default: FakePlot }));
const at = (value: string) => parseDateTime(value, 'x').getTime();
/** Stand-in plot: one button plays a Brush selection over the first two hours. */
function FakePlot(props: EChartProps): ReactElement {
  return <div role="img" aria-label={props.ariaLabel}>
    <button type="button" onClick={() => props.onEvents?.brushEnd?.({ areas: [{ coordRange: [at('2026-09-01T00:00:00'), at('2026-09-01T02:00:00')] }] }, { dispatchAction: () => {} } as never)}>fake-brush</button>
  </div>;
}

const hours = ['2026-09-01T00:00:00', '2026-09-01T01:00:00', '2026-09-01T02:00:00', '2026-09-01T03:00:00', '2026-09-01T04:00:00', '2026-09-01T05:00:00'];
const series: ChartSeries[] = [{ id: 'a', name: 'A', unit: 'ea', color: 'chart-blue', points: hours.map((x, i) => [x, i + 1]) }];
const previous: ChartSeries[] = [{ id: 'p', name: 'P', unit: 'ea', color: 'chart-teal', points: hours.map((x, i) => [x, i]) }];
const frame = (props: FrameOverrides = {}) => <AnalysisChartFrame chartId="flow" title="Flow" unit="ea" series={series} compareSeries={previous} {...props} />;
const bare = (element: ReactElement) => render(<I18nProvider>{element}</I18nProvider>);
const button = (name: string) => screen.queryByRole('button', { name });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('AnalysisChartFrame without a PlatformProvider (#1953 C)', () => {
  it('renders the chart behaviour with I18nProvider alone and explains why annotations are unavailable', () => {
    bare(frame({ imageCopy: true, imagePrint: true }));
    expect(screen.getByRole('region', { name: 'Flow' })).toBeTruthy();
    for (const name of ['확대', '구간 선택', '초기화']) expect(button(name)).not.toBeNull();
    expect(button('주석')).toBeDisabled();
    expect(button('주석')).toHaveAccessibleDescription('이 화면에서 주석을 남길 수 없습니다.');
    for (const name of ['비교', '내보내기', '이미지 복사', '인쇄']) expect(button(name)).toBeNull();
  });

  it('brushes and keeps the selection local: page actions show and applying the period is disabled', () => {
    bare(frame({ selectionActions: sel => <button type="button">filter {sel.from}</button> }));
    fireEvent.click(button('구간 선택')!);
    fireEvent.click(screen.getByRole('button', { name: 'fake-brush' }));
    expect(screen.getByText(/선택 구간:/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^filter 2026-09-01T00:00:00/ })).toBeTruthy();
    expect(button('분석 구간으로 적용')).toBeDisabled();
    fireEvent.click(button('초기화')!);
    expect(screen.queryByText(/선택 구간:/)).toBeNull();
  });

  it('point activation and the point selector work on their own', () => {
    const onActivate = vi.fn();
    bare(frame({ pointActivation: { on: 'click', onActivate } }));
    fireEvent.click(button('선택 지점 실행')!);
    expect(onActivate).toHaveBeenCalledWith({ x: hours[0], seriesId: 'a', value: 1 });
  });

  it('`period.to` turns on the keyboard range picker; without it there is none', () => {
    bare(frame());
    expect(screen.queryByRole('group', { name: '빠른 구간 선택' })).toBeNull();
    cleanup();
    bare(frame({ period: { from: hours[0], to: '2026-09-01T06:00:00' } }));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    const quick = screen.getByRole('group', { name: '빠른 구간 선택' });
    fireEvent.click(within(quick).getByRole('button', { name: '1시간' }));
    expect(screen.getByText(/선택 구간:/).textContent).toContain('05:00');
  });

  it('the point actions menu works on its own', async () => {
    const onSelect = vi.fn();
    bare(frame({ pointActions: [{ id: 'open', label: '열기', onSelect }] }));
    act(() => { button('지점 동작')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    fireEvent.click(await screen.findByRole('menuitem', { name: '열기' }));
    expect(onSelect).toHaveBeenCalledWith({ x: hours[0], seriesId: 'a', value: 1 });
  });

  it('a new period resets the local selection; a period in another form is not used', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rerender } = bare(frame({ period: { to: '2026-09-01T06:00:00' } }));
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.click(within(screen.getByRole('group', { name: '빠른 구간 선택' })).getByRole('button', { name: '1시간' }));
    expect(screen.getByText(/선택 구간:/)).toBeTruthy();
    rerender(<I18nProvider>{frame({ period: { to: '2026-09-01T07:00:00' } })}</I18nProvider>);
    expect(screen.queryByText(/선택 구간:/)).toBeNull();
    rerender(<I18nProvider>{frame({ period: { to: '2026-09-01T06:00:00Z' } })}</I18nProvider>);
    expect(screen.queryByRole('group', { name: '빠른 구간 선택' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('drops the previous period’s point selection and open point menu in its first commit', async () => {
    const pointActions = [{ id: 'open', label: '열기', onSelect: vi.fn() }];
    const commits: { picker: string | undefined; chosen: boolean; menu: boolean }[] = [];
    const tree = (to: string) => <I18nProvider>
      <Profiler id="frame" onRender={() => commits.push({
        picker: document.querySelector<HTMLSelectElement>('[aria-label="차트 지점 선택"]')?.value,
        chosen: [...document.querySelectorAll('[aria-live="polite"]')].some(node => node.textContent?.includes('2 ea')),
        menu: !!document.querySelector('[role="menuitem"]'),
      })}>
        {frame({ period: { to }, pointActions })}
      </Profiler>
    </I18nProvider>;
    const view = render(tree('2026-09-01T06:00:00'));
    const selected = JSON.stringify(['a', hours[1]]);
    fireEvent.change(screen.getByRole('combobox', { name: '차트 지점 선택' }), { target: { value: selected } });
    fireEvent.click(screen.getByRole('button', { name: '이 지점만 선택' }));
    act(() => { button('지점 동작')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    await screen.findByRole('menuitem', { name: '열기' });
    expect(commits.at(-1)).toEqual({ picker: selected, chosen: true, menu: true });
    commits.length = 0;
    view.rerender(tree('2026-09-01T07:00:00'));
    expect.soft(commits[0]?.picker).toBe(JSON.stringify(['a', hours[0]]));
    expect.soft(commits[0]?.chosen).toBe(false);
    expect.soft(commits[0]?.menu).toBe(false);
  });

  it('clears the previous export status in the first commit of a new period', () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const commits: (string | null | undefined)[] = [];
    const tree = (to: string) => <I18nProvider>
      <Profiler id="frame" onRender={() => commits.push(document.querySelector('[role="status"]')?.textContent)}>
        {frame({ period: { to }, exportActions: { exportAllowed: true } })}
      </Profiler>
    </I18nProvider>;
    const view = render(tree('2026-09-01T06:00:00'));
    fireEvent.click(button('내보내기')!);
    fireEvent.click(button('내보내기 CSV')!);
    expect(commits.at(-1)).toBe('flow.csv 내보냄 (보이는 시리즈)');
    commits.length = 0;
    view.rerender(tree('2026-09-01T07:00:00'));
    expect(commits[0]).toBe('');
  });

  it.each([
    ['이미지 복사', '이미지를 복사하거나 내려받지 못했습니다', () => {
      let finish!: () => void;
      const action = vi.spyOn(imageActions, 'copyChartImage').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve('failed'); }));
      return { action, finish: () => finish() };
    }],
    ['인쇄', '인쇄를 준비하지 못했습니다', () => {
      let finish!: () => void;
      const action = vi.spyOn(imageActions, 'printChartImage').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(false); }));
      return { action, finish: () => finish() };
    }],
  ] as const)('reports a pending %s failure after the period changes (#3609)', async (name, message, deferAction) => {
    const { action, finish } = deferAction();
    const tree = (to: string) => <I18nProvider>
      {frame({ period: { to }, exportActions: { exportAllowed: true }, imageCopy: true, imagePrint: true })}
    </I18nProvider>;
    const view = render(tree('2026-09-01T06:00:00'));
    await screen.findByRole('img');
    fireEvent.click(button('내보내기')!);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(action).toHaveBeenCalledTimes(1);
    view.rerender(tree('2026-09-01T07:00:00'));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await act(async () => { finish(); });
    expect(screen.getByRole('status')).toHaveTextContent(message);
  });

  it('closes the range picker in the first commit of a new period', () => {
    const commits: (string | null | undefined)[] = [];
    const tree = (to: string) => <I18nProvider>
      <Profiler id="frame" onRender={() => commits.push(document.querySelector('[aria-label="구간 선택"]')?.getAttribute('aria-expanded'))}>
        {frame({ period: { from: hours[0], to } })}
      </Profiler>
    </I18nProvider>;
    const view = render(tree('2026-09-01T06:00:00'));
    fireEvent.click(button('구간 선택')!);
    expect(commits.at(-1)).toBe('true');
    commits.length = 0;
    view.rerender(tree('2026-09-01T07:00:00'));
    expect(commits[0]).toBe('false');
    expect(button('구간 선택')).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens exactly the allowed export actions; results go to notify, else a status line', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const blobs: Blob[] = [];
    const create = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:csv'; }); const keep = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = create; URL.revokeObjectURL = () => {};
    onTestFinished(() => { URL.createObjectURL = keep.create; URL.revokeObjectURL = keep.revoke; });
    const notify = vi.fn();
    bare(frame({ exportActions: { exportAllowed: true, notify }, period: { from: hours[0], to: '2026-09-01T06:00:00' } }));
    expect(button('이미지 복사')).toBeNull();
    fireEvent.click(button('내보내기')!);
    fireEvent.click(button('내보내기 CSV')!);
    expect(create).toHaveBeenCalledTimes(1);
    // The period goes into the header as given: wall-clock, not converted (ADR-0064).
    expect((await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(blobs[0]!); })).split('\n')[0]).toContain('scopeId= · from=2026-09-01T00:00:00 · to=2026-09-01T06:00:00');
    expect(notify).toHaveBeenCalledWith('flow.csv 내보냄 (보이는 시리즈)');
    cleanup();
    bare(frame({ imageCopy: true, exportActions: { exportAllowed: true } }));
    fireEvent.click(button('내보내기')!);
    expect(button('이미지 복사')).not.toBeNull();
    fireEvent.click(button('내보내기 CSV')!);
    expect(screen.getByRole('status').textContent).toBe('flow.csv 내보냄 (보이는 시리즈)');
    cleanup();
    bare(frame({ imageCopy: true, exportActions: { exportAllowed: false, notify } }));
    expect(button('내보내기')).toBeNull();
    expect(button('이미지 복사')).toBeNull();
  });
});

describe('AnalysisChartFrame inside a platform keeps the manifest gate (#1953 C)', () => {
  const session = testSession(['platform:view', 'analytics:view']);
  const adapter = testAdapter({ session: () => session });
  const mount = (element: ReactElement, canExport: boolean) => {
    window.history.replaceState(null, '', '/?v=1');
    return render(<I18nProvider><PlatformProvider adapter={adapter} registry={exportRegistry(canExport)}>{element}</PlatformProvider></I18nProvider>);
  };
  it('exportActions never opens a menu whose features.export is off, and period is ignored', async () => {
    const notify = vi.fn();
    mount(frame({ imageCopy: true, exportActions: { exportAllowed: true, notify }, period: { from: hours[0], to: '2026-09-01T06:00:00' } }), false);
    await screen.findByRole('region', { name: 'Flow' });
    expect(button('내보내기')).toBeNull();
    expect(button('이미지 복사')).toBeNull();
    expect(screen.queryByRole('group', { name: '빠른 구간 선택' })).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });
  it('a closed policy does not hide what the manifest opens, and Apply stays', async () => {
    mount(frame({ imageCopy: true, exportActions: { exportAllowed: false } }), true);
    await screen.findByRole('region', { name: 'Flow' });
    fireEvent.click(button('내보내기')!);
    expect(button('이미지 복사')).not.toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog', { name: '내보내기' }), { key: 'Escape' });
    fireEvent.click(button('구간 선택')!);
    fireEvent.click(screen.getByRole('button', { name: 'fake-brush' }));
    expect(button('분석 구간으로 적용')).not.toBeNull();
  });

  it('the CSV note names the file that was downloaded when the chart id holds other characters', async () => {
    let downloaded = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.download; });
    const keep = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = () => 'blob:csv'; URL.revokeObjectURL = () => {};
    onTestFinished(() => { URL.createObjectURL = keep.create; URL.revokeObjectURL = keep.revoke; });
    mount(<>{frame({ chartId: 'made:menu:chart-1' })}<ToastProbe /></>, true);
    fireEvent.click(await screen.findByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(downloaded).toBe('made-menu-chart-1.csv');
    expect(await screen.findByText(`${downloaded} 내보냄 (보이는 시리즈, 현재 적용 Context 기준)`)).toBeTruthy();
  });

  it('the CSV note inside a platform still names the applied Context', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const keep = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = () => 'blob:csv'; URL.revokeObjectURL = () => {};
    onTestFinished(() => { URL.createObjectURL = keep.create; URL.revokeObjectURL = keep.revoke; });
    mount(<>{frame()}<ToastProbe /></>, true);
    fireEvent.click(await screen.findByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(await screen.findByText('flow.csv 내보냄 (보이는 시리즈, 현재 적용 Context 기준)')).toBeTruthy();
  });
});
