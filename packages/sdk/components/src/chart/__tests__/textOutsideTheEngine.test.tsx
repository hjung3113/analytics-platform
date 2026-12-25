// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { AnalysisChart } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { EChartProps } from '../EChart';
import { LaneTimeline } from '../LaneTimeline';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import { SmallMultiplesGrid } from '../SmallMultiplesGrid';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';

vi.mock('../EChartImpl', () => ({ default: ({ ariaLabel }: EChartProps) => <div role="img" aria-label={ariaLabel} /> }));
const observer = installResizeObserver();
/** 10px a letter, whatever the font, so each expectation can be counted by hand. */
beforeEach(() => { setChartTextMeasurer(text => [...text].length * 10); });
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); });
afterAll(() => observer.restore());

const pieces = (element: Element) => [...element.querySelectorAll<HTMLElement>('[data-painted-text]')];
/** What is painted of a text: the decoration, which CSS writes from an attribute, else the text itself. */
const drawn = (element: Element) => pieces(element).map(({ dataset }) => dataset.paintedText).join('') || (element.querySelector('[aria-hidden]') ? '' : element.textContent);

const slices = [{ id: 'a', label: 'Waiting for a part', value: 251 }, { id: 'b', label: 'Waiting for a person', value: 195 }, { id: 'c', label: 'Transfer', value: 142 }];
const donut = (props: Partial<Parameters<typeof AnalysisChart>[0]> = {}) => <I18nProvider><AnalysisChart chartId="d" title="Donut" unit="h" size="fill" chrome="standard"
  legendPlacement="side" spec={{ kind: 'donut', slices }} {...props} /></I18nProvider>;
const entries = () => slices.map(({ label }) => screen.getByTitle(title => title.startsWith(`${label} · `)));

describe('the legend of a donut', () => {
  it('writes each value whole or not at all, at every width of the column', async () => {
    observer.resize(400, 200);
    render(donut());
    await screen.findByRole('img');
    const wholes = ['Waiting for a part · 251 · 42.7%', 'Waiting for a person · 195 · 33.2%', 'Transfer · 142 · 24.1%'];
    expect(entries().map(drawn)).toEqual(wholes);
    for (let width = 30; width <= 340; width += 10) {
      act(() => observer.resize(width, 200));
      for (const [i, entry] of entries().entries()) {
        const [value, share] = [String(slices[i]?.value), wholes[i]?.split(' · ')[2] ?? ''];
        const text = drawn(entry);
        const [, ...figures] = text.split(' · ');
        expect([[], [value], [value, share]], `${width}px: ${text}`).toContainEqual(figures);
        if (text !== '·') expect([...text].length * 10, `${width}px: ${text}`).toBeLessThanOrEqual(width);
        expect(entry.textContent).toBe(wholes[i]);
      }
    }
  });
  it('paints each figure as one piece that leaves the line whole, over a text that is read, selected and copied whole', async () => {
    observer.resize(400, 200);
    render(donut());
    await screen.findByRole('img');
    const entry = entries()[0]!;
    expect(pieces(entry).map(({ dataset }) => dataset.paintedText)).toEqual(['Waiting for a part', ' · 251', ' · 42.7%']);
    // One line high and wrapping: what has no room stands on the next line, which is clipped. jsdom lays nothing out, so `contract-chart.spec.ts` shows it.
    expect(entry.querySelector('[aria-hidden]')).toHaveClass('flex', 'flex-wrap', 'overflow-clip', 'inset-y-0', 'pointer-events-none');
    for (const piece of pieces(entry).slice(1)) expect(piece).toHaveClass('whitespace-pre');
    expect(entry.textContent).toBe('Waiting for a part · 251 · 42.7%');
  });
  it('keeps the value of a slice without a name when only the share has no room', async () => {
    observer.resize(60, 200);
    render(donut({ spec: { kind: 'donut', slices: [{ id: 'a', label: '', value: 251 }, { id: 'b', label: 'Transfer', value: 142 }] } }));
    await screen.findByRole('img');
    expect(drawn(screen.getByTitle('251 · 63.9%'))).toBe('251');
  });
  it('drops the share first, then letters of the name, then the value', async () => {
    observer.resize(240, 200);
    render(donut());
    await screen.findByRole('img');
    expect(entries().map(drawn)).toEqual(['Waiting for a part · 251', 'Waiting for a per… · 195', 'Transfer · 142 · 24.1%']);
    act(() => observer.resize(140, 200));
    expect(entries().map(drawn)).toEqual(['Wait…art · 251', 'Wait…son · 195', 'Transfer · 142']);
    act(() => observer.resize(80, 200));
    expect(entries().map(drawn)).toEqual(['Wait…art', 'Wait…son', 'Transfer']);
  });
  it('measures nothing in a panel that was never shown, and nothing again when it comes back in the same size', async () => {
    const measured: string[] = [];
    setChartTextMeasurer(text => { measured.push(text); return [...text].length * 10; });
    observer.resize(140, 200);
    const panel = (visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}>{donut()}</WorkspacePanelVisibleContext.Provider>;
    const { rerender } = render(panel(false));
    await screen.findByRole('img');
    expect(measured).toEqual([]);
    expect(entries().map(drawn)[0]).toBe('Waiting for a part · 251 · 42.7%');
    rerender(panel(true));
    expect(entries().map(drawn)[0]).toBe('Wait…art · 251');
    measured.length = 0;
    // A hidden box is 0px wide.
    act(() => observer.resize(0, 0)); rerender(panel(false)); rerender(panel(true)); act(() => observer.resize(140, 200));
    expect(entries().map(drawn)[0]).toBe('Wait…art · 251');
    expect(measured).toEqual([]);
  });
  it('fits nothing while a panel that was shown is hidden with its size kept, and once when it is back', async () => {
    const measured: string[] = [];
    setChartTextMeasurer(text => { measured.push(text); return [...text].length * 10; });
    observer.resize(140, 200);
    const panel = (visible: boolean, spec = slices) => <WorkspacePanelVisibleContext.Provider value={visible}>{donut({ spec: { kind: 'donut', slices: spec } })}</WorkspacePanelVisibleContext.Provider>;
    const { rerender } = render(panel(true));
    await screen.findByRole('img');
    rerender(panel(false));
    measured.length = 0;
    const renamed = slices.map(slice => ({ ...slice, label: slice.label.replace('Transfer', 'Transport') }));
    // A tab behind another one keeps its box.
    act(() => observer.resize(80, 200)); rerender(panel(false, renamed));
    expect(measured).toEqual([]);
    rerender(panel(true, renamed));
    expect(['Waiting for a part', 'Waiting for a person', 'Transport'].map(name => drawn(screen.getByTitle(title => title.startsWith(`${name} · `))))).toEqual(['Wait…art', 'Wait…son', 'Transpo…']);
  });
  it('leaves the rounding note its own line in a low panel', async () => {
    observer.resize(340, 200);
    render(donut({ legendPlacement: undefined, spec: { kind: 'donut', slices: slices.map(slice => ({ ...slice, value: 100 })) } }));
    await screen.findByRole('img');
    // Three times 33.3% is 99.9%, so the note is there.
    expect(screen.getByText(/반올림/)).toBeInTheDocument();
    // The list gives way down to one line (16px and 4px above and below), and no further: a higher floor would make a one-line legend push the ring.
    // The row never falls below the ring (112px) and that line, so nothing below is drawn over them.
    expect(screen.getByRole('group', { name: '범례' })).toHaveClass('min-h-6', 'shrink');
    expect(screen.getByRole('group', { name: '범례' })).not.toHaveClass('shrink-0');
    expect(screen.getByTestId('chart-legend-layout')).toHaveClass('min-h-34');
  });
});

it('keeps the name of the chosen slice inside the ring', async () => {
  // The hole is 55% of the 200px plot: 110px across, 96px where the first and the last of three lines end, less 4px beside the ring on each side.
  observer.resize(400, 200);
  render(donut({ spec: { kind: 'donut', slices, selectedId: 'a' } }));
  await screen.findByRole('img');
  const centre = screen.getByTestId('donut-centre');
  const lines = () => [...centre.children].map(drawn);
  expect([0, 1, 2].map(i => centre.style.getPropertyValue(`--donut-room-${i}`))).toEqual(['88px', '100px', '88px']);
  // jsdom lays nothing out: the class gives each line that width.
  for (const [i, line] of [...centre.children].entries()) expect(line).toHaveClass(`max-w-(--donut-room-${i})`);
  for (const line of centre.children) expect(line.querySelector('[aria-hidden]')).toHaveClass('justify-center');
  act(() => observer.resize(88, 200));
  expect(lines()).toEqual(['Waiting…', '251', '42.7%']);
  expect(centre.children[0]).toHaveTextContent('Waiting for a part');
  // A name that cannot keep three letters is left out; the figures stay whole.
  act(() => observer.resize(35, 200));
  expect(lines()).toEqual(['', '251', '']);
});

it('writes the dates of a donut whole or not at all, in its legend and its centre', async () => {
  observer.resize(230, 200);
  const dated = ['2026-09-19', '2026-09-20'].map((label, i) => ({ id: label, label, value: 251 - i * 100 }));
  render(donut({ spec: { kind: 'donut', slices: dated, selectedId: '2026-09-19' } }));
  await screen.findByRole('img');
  const legend = () => dated.map(({ label }) => drawn(screen.getByTitle(title => title.startsWith(`${label} · `))));
  const centre = () => drawn(screen.getByTestId('donut-centre').children[0]!);
  expect([legend(), centre()]).toEqual([['2026-09-19 · 251 · 62.4%', '2026-09-20 · 151 · 37.6%'].map(text => text.slice(0, 16)), '2026-09-19']);
  act(() => observer.resize(90, 200));
  expect([legend(), centre()]).toEqual([['·', '·'], '']);
});

it('fits the centre to the height the ring is drawn in, not to a higher box around it', async () => {
  observer.resize(400, 300);
  render(donut({ height: 200, spec: { kind: 'donut', slices, selectedId: 'a' } }));
  await screen.findByRole('img');
  const centre = screen.getByTestId('donut-centre');
  expect([0, 1, 2].map(i => centre.style.getPropertyValue(`--donut-room-${i}`))).toEqual(['88px', '100px', '88px']);
  expect(centre.parentElement!.style.getPropertyValue('--donut-height')).toBe('200px');
  expect(centre.parentElement).toHaveClass('top-0', 'h-(--donut-height)');
  expect(centre.parentElement).not.toHaveClass('inset-0');
});

describe('names in the 112px gutter', () => {
  const cell = (name: string) => screen.getByText(name).closest('.w-28')!;
  const fillText = vi.fn();
  beforeEach(() => {
    fillText.mockClear();
    const context = new Proxy({ fillText, measureText: (text: string) => ({ width: [...text].length * 10 }) } as Record<string, unknown>, { get: (own, key: string) => own[key] ?? (() => undefined) });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    // jsdom's own pointer event has no position.
    vi.stubGlobal('PointerEvent', class extends MouseEvent {});
    observer.resize(600, 200);
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('writes the lane names of the ordered track without squeezing a letter', () => {
    render(<I18nProvider><OrderedIntervalTrack ariaLabel="Track" axisLabel="Order of the events" domain={[0, 10]} states={{ ok: { label: 'ok', colorToken: 'chart-series-1' } }}
      lanes={['Robot arm of the north', 'Conveyor belt', 'Washer'].map((label, i) => ({ laneKey: String(i), label }))} items={[{ id: 'x', laneKey: '0', orderStart: 1, orderEnd: 2, state: 'ok', label: 'x' }]} /></I18nProvider>);
    const gutter = fillText.mock.calls.filter(([, x]) => x === 8);
    expect(gutter.map(([text]) => text as string)).toEqual(['Order of…', 'Robot ar…', 'Conveyor…', 'Washer']);
    for (const call of gutter) expect(call, 'a maximum width squeezes the letters').toHaveLength(3);
  });
  // 96px hold nine letters.
  it.each([
    { names: ['Robot north', 'Robot south', 'Washer'], shown: ['Robot no…', 'Robot so…', 'Washer'] },
    { names: ['Line robot 1', 'Line robot 2'], shown: ['Line…ot 1', 'Line…ot 2'] },
    // Nothing short tells these apart: a dot says that a lane is there, and the pointer and a screen reader get the name.
    { names: ['Loading robot of the north line', 'Loading robot of the south line'], shown: ['·', '·'] },
    // A part of a date reads as another date (#4747), so a list of dates has no short form.
    { names: ['2026-09-19', '2026-09-20', '2026-09-21'], shown: ['·', '·', '·'] },
    { names: ['09-19 09:00', '09-20 09:00'], shown: ['·', '·'] },
    { names: ['09-19', '09-20'], shown: ['09-19', '09-20'] },
  ])('writes no two lane names alike: $shown', ({ names, shown }) => {
    render(<I18nProvider><LaneTimeline ariaLabel="Lanes" lanes={names.map(label => ({ id: label, label, segments: [{ id: label, start: 0, end: 10 }] }))} /></I18nProvider>);
    const cells = names.map(cell);
    expect(cells.map(drawn)).toEqual(shown);
    expect(cells.map(node => node.textContent)).toEqual(names);
  });
  it('tells the whole name of a shortened lane to the pointer, also of a lane without a segment', () => {
    const names = ['Loading robot of the north line', 'Loading robot of the south line', 'Washer'];
    render(<I18nProvider><LaneTimeline ariaLabel="Lanes" lanes={names.map(label => ({ id: label, label, segments: label === 'Washer' ? [{ id: label, start: 0, end: 10 }] : [] }))} /></I18nProvider>);
    const plot = screen.getByRole<HTMLCanvasElement>('img');
    const over = (clientX: number, clientY: number) => { fireEvent.pointerMove(plot, { clientX, clientY }); return plot.title; };
    expect([over(20, 12), over(20, 36), over(20, 60), over(20, 12), over(200, 12)]).toEqual([names[0], names[1], '', names[0], '']);
  });
  it('tells the whole name of a shortened lane of the ordered track to the pointer', () => {
    const names = ['Robot arm of the north', 'Washer'];
    render(<I18nProvider><OrderedIntervalTrack ariaLabel="Track" domain={[0, 10]} states={{ ok: { label: 'ok', colorToken: 'chart-series-1' } }}
      lanes={names.map((label, i) => ({ laneKey: String(i), label }))} items={[{ id: 'x', laneKey: '1', orderStart: 1, orderEnd: 2, state: 'ok', label: 'x' }]} /></I18nProvider>);
    const plot = screen.getByRole<HTMLCanvasElement>('img', { name: 'Track' });
    const over = (clientX: number, clientY: number) => { fireEvent.pointerMove(plot, { clientX, clientY }); return plot.title; };
    expect([over(20, 12), over(20, 36), over(20, 12), over(200, 12)]).toEqual([names[0], '', names[0], '']);
  });
  it.each(['lane chart', 'ordered track'])('names no row that is no longer under the pointer after a scroll or when it leaves: %s', kind => {
    const names = ['Loading robot of the north line', 'Loading robot of the south line', 'Washer'];
    const { container } = render(<I18nProvider>{kind === 'lane chart'
      ? <LaneTimeline ariaLabel="Plot" lanes={names.map(label => ({ id: label, label, segments: label === 'Washer' ? [{ id: label, start: 0, end: 10 }] : [] }))} />
      : <OrderedIntervalTrack ariaLabel="Plot" domain={[0, 10]} states={{ ok: { label: 'ok', colorToken: 'chart-series-1' } }} lanes={names.map(label => ({ laneKey: label, label }))} items={[]} />}</I18nProvider>);
    const plot = screen.getByRole<HTMLCanvasElement>('img', { name: 'Plot' });
    const over = () => { fireEvent.pointerMove(plot, { clientX: 20, clientY: 12 }); return plot.title; };
    expect(over()).toBe(names[0]);
    const scroller = container.querySelector('[data-lane-scroll], [data-ordered-scroll]')!;
    scroller.scrollTop = 24;
    fireEvent.scroll(scroller);
    expect(plot.title).toBe('');
    expect(over()).toBe(names[1]);
    // A move that comes before the scroll is rendered reads the row that is there now.
    act(() => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll'));
      plot.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: 12, bubbles: true }));
    });
    expect(plot.title).toBe(names[0]);
    fireEvent.pointerLeave(plot);
    expect(plot.title).toBe('');
  });
  it('fits no lane name in a panel that was never shown', () => {
    const measured: string[] = [];
    setChartTextMeasurer(text => { measured.push(text); return [...text].length * 10; });
    const label = 'Robot arm of the north';
    const panel = (visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}><I18nProvider>
      <LaneTimeline ariaLabel="Lanes" lanes={[{ id: 'a', label, segments: [{ id: 'a', start: 0, end: 10 }] }]} />
      <OrderedIntervalTrack ariaLabel="Track" domain={[0, 10]} states={{ ok: { label: 'ok', colorToken: 'chart-series-1' } }} lanes={[{ laneKey: 'a', label }]} items={[]} />
    </I18nProvider></WorkspacePanelVisibleContext.Provider>;
    const { rerender } = render(panel(false));
    expect(measured.filter(text => text.startsWith('Robot'))).toEqual([]);
    rerender(panel(true));
    expect(drawn(cell(label))).toBe('Robot ar…');
    expect(fillText.mock.calls.filter(([, x]) => x === 8).at(-1)?.[0]).toBe('Robot ar…');
  });
});

it('writes the dates of a small-multiples grid whole or not at all', () => {
  const labels = ['2026-09-19', '2026-09-20', '2026-09-21'];
  observer.resize(90, 16);
  render(<I18nProvider><SmallMultiplesGrid title="Grid" unit="s" series={labels.map(label => ({ id: label, label, points: [{ x: '2026-09-25T00:00:00', y: 1 }] }))} /></I18nProvider>);
  const titles = labels.map(name => within(screen.getByRole('button', { name })).getByText(name).parentElement!);
  expect(titles.map(drawn)).toEqual(['·', '·', '·']);
  expect(titles.map(title => title.getAttribute('title'))).toEqual(labels);
  act(() => observer.resize(100, 16));
  expect(titles.map(drawn)).toEqual(labels);
  // One piece, like a figure: a box that shrinks before the next fitting leaves the date out and does not cut it. `contract-chart.spec.ts` shows it.
  for (const title of titles) expect(pieces(title)[0]).toHaveClass('whitespace-pre');
  for (const title of titles) expect(pieces(title)[0]).not.toHaveClass('overflow-hidden');
});

it('tells the tiles of a small-multiples grid apart', () => {
  observer.resize(90, 16);
  const labels = ['Line robot 1', 'Line robot 2', 'Washer'];
  render(<I18nProvider><SmallMultiplesGrid title="Grid" unit="s" series={labels.map(label => ({ id: label, label, points: [{ x: '2026-09-25T00:00:00', y: 1 }] }))} /></I18nProvider>);
  const titles = labels.map(name => within(screen.getByRole('button', { name })).getByText(name).parentElement!);
  expect(titles.map(drawn)).toEqual(['Line…ot 1', 'Line…ot 2', 'Washer']);
  expect(titles.map(title => title.getAttribute('title'))).toEqual(['Line robot 1', 'Line robot 2', null]);
});
