// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import type { ECharts } from 'echarts/core';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartDirectRange } from '../ChartDirectRange';
import type { Selection } from '../useChartRange';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function pointer(target: EventTarget, type: string, clientX: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 10 });
  Object.assign(event, { pointerId, isPrimary: true });
  act(() => target.dispatchEvent(event));
}

function gesture() {
  let step = 40;
  let width = 120;
  let rendered: (() => void) | undefined;
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const host = document.createElement('div');
  const dom = host.appendChild(document.createElement('div'));
  let capture = 0;
  Object.assign(host, {
    setPointerCapture: vi.fn((pointerId: number) => { capture = pointerId; }),
    hasPointerCapture: vi.fn((pointerId: number) => capture === pointerId),
    releasePointerCapture: vi.fn(() => { capture = 0; }),
  });
  const chart = {
    getDom: () => dom,
    getModel: () => ({ getComponent: () => ({ coordinateSystem: { getRect: () => ({ x: 0, y: 24, width, height: 60 }) } }) }),
    convertToPixel: (_axis: unknown, index: number) => 20 + index * step,
    on: (_event: string, listener: () => void) => { rendered = listener; },
    off: vi.fn(),
  } as unknown as ECharts;
  const onChange = vi.fn();
  const view = (categories: string[], value: Selection | null = null) => <I18nProvider>
    <ChartDirectRange chart={chart} categories={categories} value={value} brushing={false} onChange={onChange} />
  </I18nProvider>;
  const mounted = render(view(['25', '26', '27']));
  const flush = () => act(() => {
    for (const [key, callback] of [...frames]) if (frames.delete(key)) callback(performance.now());
  });
  flush();
  const rail = host.querySelector('[data-chart-direct-range]')!;
  const start = () => { pointer(rail, 'pointerdown', 20); pointer(window, 'pointermove', 60); };
  return {
    onChange, host, flush, start,
    changeCategories: (categories: string[], value?: Selection) => mounted.rerender(view(categories, value)),
    geometry: (size: number, spacing: number) => { width = size; step = spacing; rendered?.(); },
  };
}

it.each(['replacement', 'zoom'] as const)('restores the previous range when %s changes a live drag', change => {
  const { onChange, host, flush, start, changeCategories, geometry } = gesture();
  start();
  flush();
  expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '26' });
  if (change === 'replacement') changeCategories(['26', '27', '28']);
  else geometry(120, 60);
  pointer(window, 'pointerup', 100);
  flush();
  expect(onChange.mock.calls).toEqual([[{ from: '25', to: '26' }], [null]]);
  expect(host.hasAttribute('data-direct-range-moving')).toBe(false);
});

it.each(['pointercancel', 'pointerup', 'lostpointercapture', 'blur'] as const)(
  'cleans up %s and lets the same chart accept another drag',
  ending => {
    const { onChange, host, flush, start, geometry } = gesture();
    start();
    flush();
    if (ending === 'pointercancel' || ending === 'pointerup') {
      geometry(0, 40);
      flush();
    }
    if (ending === 'blur') act(() => window.dispatchEvent(new Event('blur')));
    else pointer(ending === 'lostpointercapture' ? host : window, ending, 60);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(host.hasAttribute('data-direct-range-moving')).toBe(false);
    geometry(120, 40);
    flush();
    start();
    pointer(window, 'pointerup', 100);
    expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '27' });
  },
);

it('updates the band when an idle chart receives new categories and a new controlled value', () => {
  const { host, changeCategories } = gesture();
  const start = host.querySelector('[data-range-grip="start"]')!;
  expect(start.hasAttribute('data-active')).toBe(false);
  changeCategories(['26', '27', '28'], { from: '26', to: '27' });
  expect(start.hasAttribute('data-active')).toBe(true);
});

it.each([
  ['plot edges', 160, 40, ['25', '26', '27', '28'], { from: '25', to: '28' }],
  ['one interior category', 80, 20, ['25', '26', '27', '28'], { from: '26', to: '26' }],
] as const)('centers the visible handles on the band lines at %s', (_, width, step, categories, value) => {
  const { host, changeCategories, geometry, flush } = gesture();
  geometry(width, step);
  changeCategories([...categories], value);
  flush();

  const rail = host.querySelector<HTMLElement>('[data-chart-direct-range]')!;
  const band = rail.previousElementSibling as HTMLElement;
  const translateX = (node: HTMLElement) => parseFloat(node.style.translate) || 0;
  const left = translateX(band);
  const right = left + parseFloat(band.style.width);
  for (const [grip, line] of [['start', left + 0.5], ['end', right - 0.5]] as const) {
    const button = host.querySelector<HTMLButtonElement>(`[data-range-grip="${grip}"]`)!;
    const bar = button.firstElementChild as HTMLElement;
    expect(bar.hidden).toBe(false);
    // The bar's flex position is centered in the hit target before its paint offset.
    const barCenter = translateX(button) + parseFloat(button.style.width) / 2 + translateX(bar);
    expect(barCenter).toBeCloseTo(line);
  }
});
