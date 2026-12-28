import { expect, it } from 'vitest';
import { exactTime, exactTimes, timelineTicks } from '../timelineTicks';

const NOON = Date.UTC(2026, 0, 2, 12), WIDTH = 960;
const texts = (from: number, to: number) => timelineTicks([from, to], WIDTH, undefined).map(({ text }) => text);

it.each([
  [6 * 60_000, 60_000], [60_000, 10_000], [12_000, 2_000], [6_000, 1_000], [600, 100], [30, 5], [6, 1], [1, 1],
])('over %i ms has a tick every %i ms, each with its own text', (span, step) => {
  const ticks = timelineTicks([NOON, NOON + span], WIDTH, undefined), times = ticks.map(({ time }) => time);
  expect(times).toEqual(Array.from({ length: span / step + 1 }, (_, at) => NOON + at * step));
  expect(new Set(ticks.map(({ text }) => text)).size).toBe(ticks.length);
});

it('says seconds under a minute and milliseconds under a second', () => {
  expect(texts(NOON, NOON + 60_000)[1]).toMatch(/12:00:10$/);
  expect(texts(NOON, NOON + 600)[1]).toMatch(/12:00:00\.100$/);
});

it('has a tick in every view, however narrow or odd', () => {
  for (const span of [1, 3, 17, 499, 1_001, 29_999, 59_999, 90_000]) for (const width of [100, 424, 1_800])
    expect(timelineTicks([NOON + 0.5, NOON + 0.5 + span], width, undefined).length, `${span} ms, ${width} px`).toBeGreaterThan(0);
});

it('writes a tick as the screen does where the screen has a text', () => {
  expect(timelineTicks([NOON, NOON + 600], WIDTH, time => `+${time - NOON}`).map(({ text }) => text).slice(0, 2)).toEqual(['+0', '+100']);
});

it('writes the milliseconds of a time only where it has some', () => {
  expect(exactTime(NOON)).not.toContain('.'); expect(exactTime(NOON + 7)).toBe(`${exactTime(NOON)}.007`);
});

it.each([
  ['of one day, the day once', NOON, NOON + 90_000, '2026-01-02 12:00:00 – 12:01:30'],
  ['to the millisecond where one is off a second', NOON + 7, NOON + 1_000, '2026-01-02 12:00:00.007 – 12:00:01'],
  ['over midnight, both days', NOON, NOON + 86_400_000, '2026-01-02 12:00:00 – 2026-01-03 12:00:00'],
])('says two times %s', (_, from, to, text) => { expect(exactTimes(from, to)).toBe(text); });
