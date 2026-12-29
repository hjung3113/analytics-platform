import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS, HOUR_MS, MINUTE_MS, timeLabelsFit, timeTickLabel, timeTickLabels } from '../chartTimeLabels';
import { setChartTextMeasurer } from '../chartTextMeasure';

afterEach(() => setChartTextMeasurer(undefined));
const at = (text: string) => Date.parse(`${text}Z`);

describe('timeTickLabel (#4577)', () => {
  it.each([
    { rule: 'first tick under a day', tick: '2026-09-25T21:00:00', previous: undefined, step: 3 * HOUR_MS, text: '09-25 21:00' },
    { rule: 'same day', tick: '2026-09-25T03:00:00', previous: '2026-09-25T00:00:00', step: 3 * HOUR_MS, text: '03:00' },
    { rule: 'new day without a midnight tick', tick: '2026-09-26T01:00:00', previous: '2026-09-25T20:00:00', step: 5 * HOUR_MS, text: '09-26 01:00' },
    { rule: 'new year', tick: '2026-01-01T00:00:00', previous: '2025-12-31T23:00:00', step: HOUR_MS, text: '2026-01-01 00:00' },
    { rule: 'same calendar day a year later', tick: '2026-09-25T00:00:00', previous: '2025-09-25T00:00:00', step: HOUR_MS, text: '2026-09-25 00:00' },
    { rule: 'seconds under a minute', tick: '2026-09-25T00:00:30', previous: '2026-09-25T00:00:20', step: 10_000, text: '00:00:30' },
    { rule: 'no seconds from a minute', tick: '2026-09-25T00:01:00', previous: '2026-09-25T00:00:00', step: MINUTE_MS, text: '00:01' },
    { rule: 'first day', tick: '2025-09-26T00:00:00', previous: undefined, step: DAY_MS, text: '2025-09-26' },
    { rule: 'next day', tick: '2025-09-27T00:00:00', previous: '2025-09-26T00:00:00', step: DAY_MS, text: '09-27' },
    { rule: 'day in a new year', tick: '2026-01-01T00:00:00', previous: '2025-12-31T00:00:00', step: DAY_MS, text: '2026-01-01' },
    { rule: 'month', tick: '2025-10-01T00:00:00', previous: '2025-09-01T00:00:00', step: 'month' as const, text: '2025-10' },
  ])('writes $text for $rule', ({ tick, previous, step, text }) => {
    expect(timeTickLabel(at(tick), previous === undefined ? undefined : at(previous), step)).toBe(text);
  });

  it('measures one text per label shape, however many ticks there are', () => {
    const measured: string[] = [];
    setChartTextMeasurer(text => { measured.push(text); return text.length * 6; });
    const ticks = Array.from({ length: 48 }, (_, index) => at('2025-12-31T00:00:00') + index * HOUR_MS);
    expect(timeLabelsFit(timeTickLabels(ticks, HOUR_MS), index => index * 100)).toBe(true);
    expect(measured.sort()).toEqual(['00-00 00:00', '0000-00-00 00:00', '00:00']);
    expect(timeLabelsFit(['09-25 00:00', '01:00'], index => index * 51)).toBe(false);
  });
});
