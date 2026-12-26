import { describe, expect, it } from 'vitest';
import { checkTheme, deriveAccent } from '../index';
import { hexOf, oklab, rgbOf } from '../themeColors';

const own = (base: string) => ({ version: 1, from: 'blue', accent: deriveAccent(base) });

describe('an own accent from one picked colour (#4648)', () => {
  // The built-in accents are where «own colour» starts, so each of them has to be usable.
  it.each(['#1428a0', '#635bce', '#0b4f58', '#8a3f7a'])('makes a usable theme of %s', base => {
    expect(checkTheme(own(base))).toMatchObject({ ok: true });
  });

  it('keeps the picked colour and darkens it for hover, with light fills of the same hue', () => {
    const accent = deriveAccent('#8A3F7A');
    expect(accent.base).toBe('#8a3f7a');
    const [base, hover, soft, row] = [accent.base, accent.hover, accent.soft, accent.row].map(color => oklab(rgbOf(color)));
    expect(hover![0]).toBeCloseTo(base![0] - 0.055, 2);
    expect(soft![0]).toBeCloseTo(0.96, 2);
    expect(row![0]).toBeCloseTo(0.943, 2);
    const hue = (lab: typeof base) => Math.atan2(lab![2], lab![1]);
    expect(hue(hover)).toBeCloseTo(hue(base), 1);
    expect(hue(soft)).toBeCloseTo(hue(base), 0);
  });

  it.each(['#ffffff', '#000000', '#00ff00', '#ffff00'])('gives real colours for the extreme %s', base => {
    for (const color of Object.values(deriveAccent(base))) expect(color).toMatch(/^#[\da-f]{6}$/);
  });

  // Cutting each channel off at the edge of the screen's range would turn these toward another hue.
  it.each(['#00ff00', '#0000ff', '#ffff00', '#ff0000'])('keeps the hue and the step of %s where the full strength cannot be shown', base => {
    const [from, hover] = [base, deriveAccent(base).hover].map(color => oklab(rgbOf(color)));
    expect(hover![0]).toBeCloseTo(from![0] - 0.055, 2);
    expect(Math.abs(Math.atan2(hover![2], hover![1]) - Math.atan2(from![2], from![1]))).toBeLessThan(0.01);
  });

  it('writes channels as two digits', () => { expect(hexOf([0, 10, 255])).toBe('#000aff'); });
});
