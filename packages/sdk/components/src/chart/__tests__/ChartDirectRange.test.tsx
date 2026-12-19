// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { applyMotionPreference, type MotionPreference } from '@ap/ui';
import { I18nProvider } from '@ap/kernel';
import type { ECharts } from 'echarts/core';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartDirectRange } from '../ChartDirectRange';
import type { Selection } from '../useChartRange';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-motion');
  vi.unstubAllGlobals();
});

function pointer(target: EventTarget, type: string, clientX: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 10 });
  Object.assign(event, { pointerId, isPrimary: true });
  act(() => target.dispatchEvent(event));
}

function gesture(osReduces = true) {
  let step = 40;
  let width = 120;
  let height = 60;
  let top = 0;
  let rendered: (() => void) | undefined;
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
  vi.stubGlobal('matchMedia', () => ({ matches: osReduces, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const host = document.createElement('div');
  host.getBoundingClientRect = () => new DOMRect(0, top, 120, 100);
  const dom = host.appendChild(document.createElement('div'));
  let capture = 0;
  Object.assign(host, {
    setPointerCapture: vi.fn((pointerId: number) => { capture = pointerId; }),
    hasPointerCapture: vi.fn((pointerId: number) => capture === pointerId),
    releasePointerCapture: vi.fn(() => { capture = 0; }),
  });
  const chart = {
    getDom: () => dom,
    getModel: () => ({ getComponent: () => ({ coordinateSystem: { getRect: () => ({ x: 0, y: 24, width, height }) } }) }),
    convertToPixel: (_axis: unknown, index: number) => 20 + index * step,
    on: (_event: string, listener: () => void) => { rendered = listener; },
    off: vi.fn(),
  } as unknown as ECharts;
  const onChange = vi.fn();
  const view = (categories: string[], value: Selection | null = null, callback = onChange) => <I18nProvider>
    <ChartDirectRange chart={chart} categories={categories} value={value} brushing={false} onChange={callback} />
  </I18nProvider>;
  const mounted = render(view(['25', '26', '27']));
  const flush = () => act(() => {
    for (const [key, callback] of [...frames]) if (frames.delete(key)) callback(performance.now());
  });
  flush();
  const rail = host.querySelector('[data-chart-direct-range]')!;
  const start = () => { pointer(rail, 'pointerdown', 20); pointer(window, 'pointermove', 60); };
  return {
    onChange, host, rail, flush, start, frames,
    changeCategories: (categories: string[], value?: Selection | null, callback?: typeof onChange) => mounted.rerender(view(categories, value, callback)),
    geometry: (size: number, spacing: number) => { width = size; step = spacing; rendered?.(); },
    vertical: (size: number, offset: number) => { height = size; top = offset; rendered?.(); },
  };
}

const categories = ['25', '26', '27'];
const preview = { from: '25', to: '26' };
const replacement = { from: '26', to: '27' };

function expectBand(host: HTMLElement, value: Selection, left: number, width: number) {
  const band = host.querySelector('[data-chart-direct-range]')!.previousElementSibling as HTMLElement;
  expect(band.hidden).toBe(false);
  expect(band.style.translate).toBe(`${left}px 24px`);
  expect(band.style.width).toBe(`${width}px`);
  for (const [grip, label] of [['start', value.from], ['end', value.to]]) {
    const handle = host.querySelector(`[data-range-grip="${grip}"]`)!;
    expect(handle).toHaveAttribute('data-active');
    expect(handle).toHaveAttribute('aria-valuetext', label);
    expect(handle.firstElementChild).not.toHaveAttribute('hidden');
  }
}

it('paints an external range on new categories immediately and calls neither callback', () => {
  const { host, onChange, flush, start, changeCategories } = gesture();
  start();
  flush();
  expect(onChange).toHaveBeenLastCalledWith(preview, 'drag');
  onChange.mockClear();
  const latest = vi.fn();
  changeCategories(['26', '27', '28'], replacement, latest);
  expectBand(host, replacement, 0, 80);
  expect(host.hasPointerCapture(1)).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(latest).not.toHaveBeenCalled();
});

it('ends a moved gesture replaced on the same axis without emitting on later moves', () => {
  const { host, onChange, flush, start, changeCategories } = gesture();
  start();
  flush();
  onChange.mockClear();
  changeCategories(categories, replacement);
  expect(host.hasPointerCapture(1)).toBe(false);
  pointer(window, 'pointermove', 100);
  pointer(window, 'pointerup', 100);
  flush();
  expect(onChange).not.toHaveBeenCalled();
  expectBand(host, replacement, 40, 80);
});

it('keeps an external replacement committed by the preview callback in the same frame', () => {
  const { host, flush, start, changeCategories } = gesture();
  const latest = vi.fn();
  const replacePreview = vi.fn(() => flushSync(() => changeCategories(categories, replacement, latest)));
  changeCategories(categories, null, replacePreview);
  start();
  flush();
  expect(replacePreview.mock.calls).toEqual([[preview, 'drag']]);
  expect(latest).not.toHaveBeenCalled();
  expect(host.hasPointerCapture(1)).toBe(false);
  expectBand(host, replacement, 40, 80);
});

it('paints an external replacement during a press and leaves it on release', () => {
  const { host, rail, onChange, changeCategories } = gesture();
  pointer(rail, 'pointerdown', 20);
  changeCategories(categories, replacement);
  pointer(window, 'pointerup', 20);
  expect(onChange).not.toHaveBeenCalled();
  expectBand(host, replacement, 40, 80);
});

it('starts a new rail selection after the consumer clears the first point', () => {
  const { rail, onChange, changeCategories } = gesture();
  pointer(rail, 'pointerdown', 20);
  pointer(window, 'pointerup', 20);
  const first = { from: '25', to: '25' };
  expect(onChange.mock.calls).toEqual([[first]]);
  changeCategories(categories, first);
  changeCategories(categories, null);
  pointer(rail, 'pointerdown', 100);
  pointer(window, 'pointerup', 100);
  expect(onChange.mock.calls).toEqual([[first], [{ from: '27', to: '27' }]]);
});

it('rolls back an invalidated gesture exactly once through the latest callback', () => {
  const { host, onChange, flush, start, changeCategories } = gesture();
  start();
  flush();
  const latest = vi.fn();
  changeCategories(['26', '27', '28'], null, latest);
  pointer(window, 'pointerup', 100);
  flush();
  expect(onChange.mock.calls).toEqual([[preview, 'drag']]);
  expect(latest.mock.calls).toEqual([[null]]);
  expect(host.hasPointerCapture(1)).toBe(false);
});

it('clears the rollback range when its original endpoints are missing on the new axis', () => {
  const { host, onChange, flush, start, changeCategories } = gesture();
  const before = { from: '25', to: '25' };
  changeCategories(categories, before);
  start();
  flush();
  changeCategories(['26', '27', '28'], before);
  expect(onChange.mock.calls).toEqual([[preview, 'drag'], [null]]);
  const band = host.querySelector('[data-chart-direct-range]')!.previousElementSibling;
  expect(band).toHaveAttribute('hidden');
  expect(host.querySelector('[data-range-grip="start"]')).not.toHaveAttribute('data-active');
});

it('recognizes a late echo of an earlier emission and continues the drag', () => {
  const { host, onChange, flush, start, changeCategories } = gesture();
  start();
  flush();
  pointer(window, 'pointermove', 100);
  flush();
  expect(onChange.mock.calls).toEqual([[preview, 'drag'], [{ from: '25', to: '27' }, 'drag']]);
  changeCategories(categories, preview);
  expect(host.hasPointerCapture(1)).toBe(true);
  pointer(window, 'pointermove', 20);
  flush();
  expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '25' }, 'drag');
});

it('rolls back on pointercancel with valid geometry and a pending move, then accepts another drag', () => {
  const { host, onChange, flush, start, frames, geometry } = gesture();
  start();
  flush();
  pointer(window, 'pointermove', 100);
  geometry(120, 40);
  expect(frames.size).toBe(2);
  pointer(window, 'pointercancel', 100);
  expect(frames.size).toBe(0);
  expect(host.hasPointerCapture(1)).toBe(false);
  expect(host).not.toHaveAttribute('data-direct-range-moving');
  expect(onChange.mock.calls).toEqual([[preview, 'drag'], [null]]);
  start();
  flush();
  expect(onChange.mock.calls).toEqual([[preview, 'drag'], [null], [preview, 'drag']]);
});

it('commits pointerup while an unchanged plot measurement is pending', () => {
  const { host, onChange, flush, start, geometry, frames } = gesture();
  start();
  geometry(120, 40);
  expect(frames.size).toBe(2);
  pointer(window, 'pointerup', 100);
  expect(frames.size).toBe(0);
  expect(host.hasPointerCapture(1)).toBe(false);
  expect(host).not.toHaveAttribute('data-direct-range-moving');
  flush();
  expect(onChange.mock.calls).toEqual([[{ from: '25', to: '27' }, 'drag']]);
});

it('keeps a live drag when only the height or the vertical position of the plot changes', () => {
  const { host, onChange, flush, start, vertical } = gesture();
  start();
  flush();
  vertical(40, -5);
  flush();
  expect(host.hasPointerCapture(1)).toBe(true);
  expect((host.querySelector('[data-chart-direct-range]')!.previousElementSibling as HTMLElement).style.height).toBe('40px');
  vertical(50, 5);
  pointer(window, 'pointerup', 100);
  flush();
  expect(onChange.mock.calls).toEqual([[preview, 'drag'], [{ from: '25', to: '27' }, 'drag']]);
});

it.each(['replacement', 'zoom'] as const)('restores the previous range when %s changes a live drag', change => {
  const { onChange, host, flush, start, changeCategories, geometry } = gesture();
  start();
  flush();
  expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '26' }, 'drag');
  if (change === 'replacement') changeCategories(['26', '27', '28']);
  else geometry(120, 60);
  pointer(window, 'pointerup', 100);
  flush();
  expect(onChange.mock.calls).toEqual([[{ from: '25', to: '26' }, 'drag'], [null]]);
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
    expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '27' }, 'drag');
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

it.each([
  ['follow', false, true], ['follow', true, false],
  ['on', false, true], ['on', true, true],
  ['reduce', false, false], ['reduce', true, false],
] as const)('handles release with choice %s and OS reduce %s', (choice: MotionPreference, osReduces, moves) => {
  applyMotionPreference(choice);
  const { host, start, flush, onChange } = gesture(osReduces);
  start();
  flush();
  pointer(window, 'pointerup', 84);
  expect(host.hasAttribute('data-direct-range-moving')).toBe(moves);
  expect(onChange).toHaveBeenLastCalledWith({ from: '25', to: '27' }, 'drag');
  applyMotionPreference('reduce');
  expect(host.hasAttribute('data-direct-range-moving')).toBe(false);
});

it('re-grabs the visible handle during release and rolls back to the controlled range on cancel', () => {
  const { host, start, flush, onChange, changeCategories, frames } = gesture(false);
  start();
  flush();
  pointer(window, 'pointerup', 84);
  const released = { from: '25', to: '27' };
  changeCategories(categories, released);
  const band = host.querySelector('[data-chart-direct-range]')!.previousElementSibling as HTMLElement;
  const handle = host.querySelector('[data-range-grip="end"]')!;
  const releasingWidth = band.style.width;
  expect(parseFloat(releasingWidth)).toBeLessThan(120);
  expect(frames.size).toBe(1);
  pointer(handle, 'pointerdown', 104);
  expect(band.style.width).toBe(releasingWidth);
  expect(frames.size).toBe(0);
  pointer(window, 'pointermove', 80);
  flush();
  expect(onChange).toHaveBeenLastCalledWith(preview, 'drag');
  pointer(window, 'pointercancel', 80);
  expect(onChange).toHaveBeenLastCalledWith(released);
  expectBand(host, released, 0, 120);
});

it('stops the release spring when the release callback commits an external range', () => {
  const { host, start, frames, changeCategories } = gesture(false);
  const latest = vi.fn();
  const replaceRelease = vi.fn(() => flushSync(() => changeCategories(categories, replacement, latest)));
  changeCategories(categories, null, replaceRelease);
  start();
  pointer(window, 'pointerup', 84);
  expect(replaceRelease.mock.calls).toEqual([[{ from: '25', to: '27' }, 'drag']]);
  expect(latest).not.toHaveBeenCalled();
  expect(frames.size).toBe(0);
  expect(host.hasPointerCapture(1)).toBe(false);
  expect(host).not.toHaveAttribute('data-direct-range-moving');
  expectBand(host, replacement, 40, 80);
});

it.each(['on', 'reduce'] as const)('uses the same controlled dates when re-grabbing during release with motion %s', (choice) => {
  applyMotionPreference(choice);
  const { host, start, flush, onChange, changeCategories } = gesture();
  const dates = ['25', '26', '27', '28', '29'];
  changeCategories(dates);
  start();
  flush();
  pointer(window, 'pointerup', 116);
  const released = { from: '25', to: '27' };
  expect(onChange).toHaveBeenLastCalledWith(released, 'drag');
  changeCategories(dates, released);
  onChange.mockClear();

  const end = host.querySelector('[data-range-grip="end"]')!;
  pointer(end, 'pointerdown', 136);
  pointer(window, 'pointermove', 146);
  flush();
  pointer(window, 'pointerup', 146);
  expect(onChange).not.toHaveBeenCalled();
  expect(end).toHaveAttribute('aria-valuetext', '27');
});
