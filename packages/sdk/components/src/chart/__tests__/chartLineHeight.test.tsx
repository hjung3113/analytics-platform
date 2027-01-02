import { render, screen, waitFor } from '@testing-library/react';
import { format, getInstanceByDom } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisChart } from '../AnalysisChart';
import { chartTextLineHeight } from '../chartTextMeasure';

/** A canvas that writes down what it is asked to measure, in which font. */
function recorder() {
  const asked: [text: string, font: string][] = [];
  const context = new Proxy({ font: '' } as Record<string, unknown>, {
    get: (target, key) => key === 'measureText'
      ? (text: string) => { asked.push([text, String(target.font)]); return { width: text.length * 7 }; }
      : Reflect.get(target, key) ?? (() => undefined),
  }) as unknown as CanvasRenderingContext2D;
  return { asked, context };
}
afterEach(() => { vi.restoreAllMocks(); });

/** The engine takes the width of this letter for the height of a line (patches/zrender). */
const PROBE = '国';

describe('the height of a line', () => {
  it('is the font size, in the engine too, and never measured on a canvas', async () => {
    const { asked, context } = recorder();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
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
});
