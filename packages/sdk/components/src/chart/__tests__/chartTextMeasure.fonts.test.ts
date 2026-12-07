// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getChartFontGeneration, measureChartText, useChartFontGeneration } from '../chartTextMeasure';

const font = { fontFamily: 'sans-serif', fontSize: 12, fontWeight: 400 };
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});

const state = { width: 20 };
const canvas = { font: '', measureText: () => ({ width: state.width }) } as unknown as CanvasRenderingContext2D;

/** A canvas whose measured width the test sets, and a `document.fonts` whose status the test sets. */
function measurerWith(status: FontFaceSetLoadStatus) {
  state.width = 20;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
  const fonts = Object.assign(new EventTarget(), { status });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  const { unmount } = renderHook(() => useChartFontGeneration({ enabled: true }));
  return { state, fonts, unmount, measure: (text = 'PM1') => measureChartText(text, font) };
}

it('does not keep a width measured while web fonts still load, so the real face is measured once they arrive (#3638)', () => {
  const { state, fonts, measure } = measurerWith('loading');
  expect(measure()).toBe(20);
  state.width = 26;
  fonts.status = 'loaded';
  expect(measure()).toBe(26);
});

it('keeps a width measured once the fonts are loaded', () => {
  const { state, measure } = measurerWith('loaded');
  expect(measure()).toBe(20);
  state.width = 26;
  expect(measure()).toBe(20);
});

it('caches regular and italic widths separately for the same text', () => {
  const { state, measure } = measurerWith('loaded');
  expect(measure()).toBe(20);
  state.width = 26;
  const italic = () => measureChartText('PM1', { ...font, fontStyle: 'italic' });
  expect(italic()).toBe(26);
  state.width = 31;
  expect(measure()).toBe(20);
  expect(italic()).toBe(26);
});

it('consults loading status for each measurement and avoids reading as well as writing cached widths while loading', () => {
  const { state, fonts, measure } = measurerWith('loaded');
  expect(measure('PM1')).toBe(20);
  state.width = 25;
  fonts.status = 'loading';
  expect(measure('PM1')).toBe(25);
  expect(measure('PM2')).toBe(25);
  state.width = 30;
  fonts.status = 'loaded';
  expect(measure('PM2')).toBe(30);
});

it('keeps at most 512 loaded widths and evicts the oldest first', () => {
  const { state, measure } = measurerWith('loaded');
  for (let i = 0; i < 513; i++) expect(measure(String(i))).toBe(20);
  state.width = 30;
  expect(measure('1')).toBe(20);
  expect(measure('0')).toBe(30);
});

it('invalidates loaded widths on loadingdone and removes the shared listener on unmount', () => {
  const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
  const { state, fonts, measure, unmount } = measurerWith('loaded');
  expect(measure()).toBe(20);
  state.width = 30;
  act(() => fonts.dispatchEvent(new Event('loadingdone')));
  expect(measure()).toBe(30);
  unmount();
  expect(remove.mock.calls.some(([event], index) => event === 'loadingdone' && remove.mock.contexts[index] === fonts)).toBe(true);
});

function installListedFonts(status: FontFaceSetLoadStatus) {
  const face = { status };
  const faces = [face];
  const fonts = Object.assign(new EventTarget(), {
    status,
    forEach: (visit: (face: { status: FontFaceLoadStatus }) => void) => faces.forEach(visit),
    ready: Promise.resolve(),
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  return {
    faces,
    settle: () => { face.status = fonts.status = 'loaded'; },
    loadingDone: () => act(() => fonts.dispatchEvent(new Event('loadingdone'))),
    subscribe: () => renderHook(() => useChartFontGeneration({ enabled: true })),
  };
}

it('counts a font that settled before the last unsubscribe and signalled after it', () => {
  const fonts = installListedFonts('loading');
  const { unmount } = fonts.subscribe();
  const before = getChartFontGeneration();
  fonts.settle();
  unmount();
  fonts.loadingDone();

  fonts.subscribe();
  expect(getChartFontGeneration() - before).toBe(1);
});

it('counts a missed arrival only once when loadingdone follows resubscription', () => {
  const fonts = installListedFonts('loading');
  const { unmount } = fonts.subscribe();
  const before = getChartFontGeneration();
  unmount();
  fonts.settle();

  fonts.subscribe();
  expect(getChartFontGeneration() - before).toBe(1);
  fonts.loadingDone();
  expect(getChartFontGeneration() - before).toBe(1);
});

it('counts a set already loaded at its first watch once, at the subscription, whatever signals follow', async () => {
  const fonts = installListedFonts('loaded');
  const before = getChartFontGeneration();
  fonts.subscribe();
  expect(getChartFontGeneration() - before).toBe(1);
  await act(async () => { await document.fonts.ready; });
  expect(getChartFontGeneration() - before).toBe(1);

  fonts.loadingDone();
  expect(getChartFontGeneration() - before).toBe(1);
});

it('counts a newly loaded face on loadingdone even if the set stays loaded', async () => {
  const fonts = installListedFonts('loaded');
  fonts.subscribe();
  await act(async () => { await document.fonts.ready; });
  const before = getChartFontGeneration();
  fonts.faces.push({ status: 'loaded' });

  fonts.loadingDone();
  expect(getChartFontGeneration() - before).toBe(1);
});

it('counts a loaded set once when its first subscription is replayed before ready and loadingdone (StrictMode)', async () => {
  const fonts = installListedFonts('loaded');
  const before = getChartFontGeneration();
  const first = fonts.subscribe();
  expect(getChartFontGeneration() - before).toBe(1);
  first.unmount();
  fonts.subscribe();
  expect(getChartFontGeneration() - before).toBe(1);

  await act(async () => { await document.fonts.ready; });
  fonts.loadingDone();
  expect(getChartFontGeneration() - before).toBe(1);
});

it('counts nothing for a listing set without a loaded face, also after ready', async () => {
  const fonts = installListedFonts('loaded');
  fonts.faces.splice(0);
  const before = getChartFontGeneration();
  fonts.subscribe();
  await act(async () => { await document.fonts.ready; });
  expect(getChartFontGeneration() - before).toBe(0);
});
