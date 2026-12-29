import { cleanup, render } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { frameOverrides } from '../__fixtures__/frameOverrides';

const HOUR = 3_600_000;
const measured: string[] = [];
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setChartTextMeasurer(text => { measured.push(text); return text.length * 6; });
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); });

/** A frame whose five hourly points cross midnight on its own date. `value` changes the drawing, not the axis. */
const frame = (day: number, value = 1) => <I18nProvider><AnalysisChartFrame chartId={`synthetic-${day}`} title={`Synthetic ${day}`} unit="s" {...frameOverrides({ xType: 'time', height: 200 })}
  series={[{ id: 's', name: 'S', unit: 's', kind: 'line', color: 'chart-blue',
    points: Array.from({ length: 5 }, (_, index) => [new Date(Date.UTC(2026, 1, day, 22) + index * HOUR).toISOString().slice(0, 19), value + index]) }]} /></I18nProvider>;

it('keeps the fitted time axis of a chart while many other charts fit theirs (#4577)', () => {
  const times = () => measured.filter(text => /\d{2}[:-]\d{2}/.test(text));
  const views = Array.from({ length: 9 }, (_, index) => render(frame(index + 1)));
  expect(times()).not.toHaveLength(0);
  measured.length = 0;
  views[0]!.rerender(frame(1, 2));
  expect(times()).toEqual([]);
});
