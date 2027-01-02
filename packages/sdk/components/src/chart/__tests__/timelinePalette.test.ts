import { expect, it } from 'vitest';
import { timelineLineLost, timelinePaletteRgb, type TimelineColor } from '../timeline/timelinePalette';

const WHITE = 'rgb(255, 255, 255)', PALE = 'rgb(250,250,250)', LINE = 'rgb(20,40,160)';
const colors = (fill: string): TimelineColor => (token, variable) =>
  variable || token === 'chart-no-data' ? fill : token === 'text-primary' ? 'rgb(20, 20, 20)' : WHITE;
const token = { colorToken: 'chart-no-data', label: 'Own', emphasis: false } as const;
const entries = [['a token', token], ['a consumer variable', { ...token, colorVariable: '--own' }]] as const;

// A theme answers for its tokens: a quiet one, such as no data, stays quiet. Only a colour someone picked is changed.
it.each(entries)('paints %s as the theme gives it, however pale', (_, entry) => {
  expect(timelinePaletteRgb(entry, colors(PALE))).toBe(PALE);
  expect(timelinePaletteRgb({ ...entry, colorHex: '#fafafa' }, colors(PALE))).not.toBe(PALE);
});

it.each(entries)('leaves the outline alone for %s of its colour', (_, entry) => {
  expect(timelineLineLost([entry], colors(LINE), LINE)).toBe(false);
  expect(timelineLineLost([{ ...entry, colorHex: '#1428a0' }], colors(LINE), LINE)).toBe(true);
});
