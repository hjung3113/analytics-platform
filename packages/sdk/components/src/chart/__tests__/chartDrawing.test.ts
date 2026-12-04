import { runInNewContext } from 'node:vm';
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { sameDrawing, useHeldDrawing } from '../chartDrawing';

it('U4 compares equal records across realms and keeps class instances opaque', () => {
  const formatter = () => 'label';
  const left: unknown = runInNewContext('({ label: { formatter }, data: [3] })', { formatter });
  const right: unknown = runInNewContext('({ label: { formatter }, data: [3] })', { formatter });
  class Series {
    label = { formatter };
    data = [3];
  }

  expect(sameDrawing(left, right, { compareFunctions: true })).toBe(true);
  expect(sameDrawing(left, new Series(), { compareFunctions: true })).toBe(false);
});

const useDeclaredDrawing = (option: Record<string, unknown>) => {
  const inDeclaredPanel = true;
  return useHeldDrawing(option, inDeclaredPanel, 'ko');
};

it('U5 holds equal cross-realm series with the same destination and releases a changed destination', () => {
  const formatter = () => 'same bar label';
  const option = (appendTo: HTMLElement) => ({
    series: [runInNewContext('({ type: "bar", data: [3], label: { show: true, formatter } })', { formatter })],
    tooltip: { appendTo },
  });
  const dest = document.createElement('div');
  const first = option(dest);
  const { result, rerender } = renderHook(useDeclaredDrawing, { initialProps: first });
  rerender(option(dest));
  expect(result.current).toBe(first);

  const moved = option(document.body);
  rerender(moved);
  expect(result.current).toBe(moved);
});

it.each([
  { id: 'U6', option: (text: string) => ({ series: [{ type: 'bar', data: [3], label: { formatter: () => text } }] }) },
  { id: 'U7', option: (text: string) => ({ xAxis: { data: ['a'], axisLabel: { formatter: () => text } } }) },
])('$id holds the option when only the identity of a label callback changes', ({ option }) => {
  const first = option('first');
  const { result, rerender } = renderHook(useDeclaredDrawing, { initialProps: first });
  rerender(option('second'));
  expect(result.current).toBe(first);
});

it('C4 holds the option with a stable cyclic opaque image', () => {
  const image = Object.assign(document.createElement('canvas'), { self: null as HTMLCanvasElement | null });
  image.self = image;
  const option = () => ({ graphic: [{ type: 'image', style: { image } }] });
  const first = option();
  const { result, rerender } = renderHook(useDeclaredDrawing, { initialProps: first });
  expect(() => rerender(option())).not.toThrow();
  expect(result.current).toBe(first);
});

it('T6 holds an equal media drawing with a fixed tooltip destination and body mode off', () => {
  const dest = document.createElement('div');
  const option = ({ appendToBody = false } = {}) => ({
    media: [{ query: { minWidth: 1 }, option: { dataZoom: [{ start: 10, end: 90 }] } }],
    tooltip: { id: 'tip', appendTo: dest, appendToBody },
  });
  const first = option();
  const { result, rerender } = renderHook(useDeclaredDrawing, { initialProps: first });
  rerender(option({ appendToBody: false }));
  expect(result.current).toBe(first);
});
