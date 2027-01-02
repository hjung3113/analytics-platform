import { render, screen, waitFor } from '@testing-library/react';
import { format, getInstanceByDom } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisChart } from '../AnalysisChart';
import { EChart, type EChartProps } from '../EChart';
import { chartTextLineHeight } from '../chartTextMeasure';

/** What the canvas was asked to measure, in which font, and how wide it says a text is. The engine keeps the first canvas it makes, so the file has one. */
const asked: [text: string, font: string][] = [];
let widthOf: (text: string) => number;
const context = new Proxy({ font: '' } as Record<string, unknown>, {
  get: (target, key) => key === 'measureText'
    ? (text: string) => { asked.push([text, String(target.font)]); return { width: widthOf(text) }; }
    : Reflect.get(target, key) ?? (() => undefined),
}) as unknown as CanvasRenderingContext2D;
beforeEach(() => {
  asked.length = 0;
  widthOf = text => text.length * 7;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
});
afterEach(() => { vi.restoreAllMocks(); });

/** Without our patch the engine takes the width of this letter for the height of a line (patches/zrender). */
const PROBE = '国';

describe('the height of a line', () => {
  it('is the font size, in the engine too, and never measured on a canvas', async () => {
    render(<I18nProvider><AnalysisChart chartId="probe" title="Synthetic" unit="%" height={400} spec={{
      kind: 'topNBar', defaultExpanded: true, topN: 2,
      items: [{ id: 'a', label: 'Alpha', value: 3, colorToken: 'chart-series-1' }, { id: 'b', label: 'Beta', value: 1, colorToken: 'chart-series-1' }],
    }} /></I18nProvider>);
    const plot = await screen.findByRole('img');
    await waitFor(() => { expect(getInstanceByDom(plot)?.getZr().storage.getDisplayList(true).length).toBeGreaterThan(0); });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter(([text]) => text === PROBE)).toEqual([]);
    expect(format.getTextRect('Alpha', 'normal 700 11.5px "Some Face", sans-serif').height).toBe(11.5);
    expect(chartTextLineHeight({ fontFamily: 'Some Face', fontSize: 11.5, fontWeight: 700 })).toBe(11.5);
  });

  // At 12 px a letter is 7.2 wide and the probe 8.4, as in some Chinese faces, so the two cannot be taken for each other.
  const PROBE_WIDTH = 8.4;
  const uneven = (text: string) => text.length * (text === PROBE ? PROBE_WIDTH : 7.2);

  it.each([
    ['12px sans-serif', 12],
    ['normal 700 .5px/20px "Some Face"', 0.5],
    ['italic 12px/1.4 Face', 12],
    ['bold 12px / 20px Face', 12],
    ['99 12px Face', 12],
    ['450.5 12px Face', 12],
    // The size is not in px: the engine measures as it always did.
    ['1em "99px Demo", sans-serif', PROBE_WIDTH],
    ['1em/20px Demo', PROBE_WIDTH],
    ['1em / 20px Demo', PROBE_WIDTH],
    ['calc(1em + 2px) Demo', PROBE_WIDTH],
    ['calc(calc(1em + 2px) + 3px ) Demo', PROBE_WIDTH],
    [String.raw`1em "A \" 99px Demo", sans-serif`, PROBE_WIDTH],
  ])('reads the size of %s where a font states it', (font, height) => {
    widthOf = uneven;
    expect(format.getTextRect('Alpha', font).height).toBeCloseTo(height);
  });

  /** What the public graphic option draws, line by line. */
  async function drawnText(style: Record<string, unknown>) {
    let chart: Parameters<NonNullable<EChartProps['onReady']>>[0] | undefined;
    render(<I18nProvider><EChart ariaLabel="Uneven" onReady={ready => { chart = ready; }} option={{ graphic: [{ type: 'text', style }] }} /></I18nProvider>);
    await waitFor(() => { expect(chart).toBeDefined(); });
    return chart?.getZr().storage.getDisplayList(true).map(item => (item.style as { text?: string }).text).filter(Boolean);
  }

  it('still fits wide letters by the measured width, so no letter is lost', async () => {
    widthOf = uneven;
    expect(await drawnText({ text: '中中中', font: '12px "Uneven Face"', width: 20, height: 18, overflow: 'breakAll', lineOverflow: 'truncate', lineHeight: 9 })).toEqual(['中中', '中']);
  });

  it.each(['1em/20px sans-serif', '1em / 20px sans-serif'])('keeps both lines of a label whose font is %s', async font => {
    widthOf = uneven;
    expect(await drawnText({ text: 'A\nB', font, width: 100, height: 18, lineOverflow: 'truncate' })).toEqual(['A', 'B']);
  });

  it('takes the size of a font the engine writes from its own options, for any numeric weight', async () => {
    widthOf = text => text === PROBE ? 13 : 7;
    expect(await drawnText({ text: 'A\nB', fontFamily: 'sans-serif', fontWeight: 1000, fontSize: 12, width: 100, height: 24, lineOverflow: 'truncate' })).toEqual(['A', 'B']);
    expect(asked.filter(([text]) => text === PROBE)).toEqual([]);
  });
});
