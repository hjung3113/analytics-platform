// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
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

/** What the reader sees of a text: the fitted copy where there is one, else the text itself. */
const drawn = (element: Element) => element.querySelector('[aria-hidden]')?.textContent ?? element.textContent ?? '';
const whole = (element: Element) => { const copy = element.cloneNode(true) as Element; copy.querySelectorAll('[aria-hidden]').forEach(node => node.remove()); return copy.textContent; };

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
        expect(whole(entry)).toBe(wholes[i]);
      }
    }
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
  it('leaves the rounding note its own line in a low panel', async () => {
    observer.resize(340, 200);
    render(donut({ legendPlacement: undefined }));
    await screen.findByRole('img');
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
  act(() => observer.resize(88, 200));
  expect(lines()).toEqual(['Waiting…', '251', '42.7%']);
  expect(whole(centre.children[0]!)).toBe('Waiting for a part');
  // A name that cannot keep three letters is left out; the figures stay whole.
  act(() => observer.resize(35, 200));
  expect(lines()).toEqual(['', '251', '']);
});

describe('names in the 112px gutter', () => {
  const fillText = vi.fn();
  beforeEach(() => {
    fillText.mockClear();
    const context = new Proxy({ fillText, measureText: (text: string) => ({ width: [...text].length * 10 }) } as Record<string, unknown>, { get: (own, key: string) => own[key] ?? (() => undefined) });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    observer.resize(600, 200);
  });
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
  ])('writes no two lane names alike: $shown', ({ names, shown }) => {
    render(<I18nProvider><LaneTimeline ariaLabel="Lanes" lanes={names.map(label => ({ id: label, label, segments: [{ id: label, start: 0, end: 10 }] }))} /></I18nProvider>);
    const cells = names.map(name => screen.getByTitle(name));
    expect(cells.map(drawn)).toEqual(shown);
    expect(cells.map(whole)).toEqual(names);
  });
});

it('tells the tiles of a small-multiples grid apart', () => {
  observer.resize(90, 16);
  const labels = ['Line robot 1', 'Line robot 2', 'Washer'];
  render(<I18nProvider><SmallMultiplesGrid title="Grid" unit="s" series={labels.map(label => ({ id: label, label, points: [{ x: '2026-09-25T00:00:00', y: 1 }] }))} /></I18nProvider>);
  const titles = labels.map(name => within(screen.getByRole('button', { name })).getByText(name).closest('.block')!);
  expect(titles.map(drawn)).toEqual(['Line…ot 1', 'Line…ot 2', 'Washer']);
  expect(titles.map(title => title.getAttribute('title'))).toEqual(['Line robot 1', 'Line robot 2', null]);
});
