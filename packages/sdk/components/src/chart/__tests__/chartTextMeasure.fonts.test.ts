// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

/** A canvas whose measured width the test sets, and a `document.fonts` whose status the test sets. */
async function measurerWith(status: FontFaceSetLoadStatus) {
  const state = { width: 20 };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font: '', measureText: () => ({ width: state.width }) } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(document, 'fonts', { configurable: true, value: { status } });
  const { chartAxisLabelMeasurer } = await import('../chartTextMeasure');
  return { state, measure: () => chartAxisLabelMeasurer()!('PM1') };
}

it('does not keep a width measured while web fonts still load, so the real face is measured once they arrive (#3638)', async () => {
  const { state, measure } = await measurerWith('loading');
  expect(measure()).toBe(20);
  state.width = 26;
  Object.defineProperty(document, 'fonts', { configurable: true, value: { status: 'loaded' } });
  expect(measure()).toBe(26);
});

it('keeps a width measured once the fonts are loaded', async () => {
  const { state, measure } = await measurerWith('loaded');
  expect(measure()).toBe(20);
  state.width = 26;
  expect(measure()).toBe(20);
});
