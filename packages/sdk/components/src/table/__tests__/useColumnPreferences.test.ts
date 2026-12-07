import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useColumnPreferences } from '../useColumnPreferences';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; }, clear: () => data.clear(), key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); }, removeItem: key => { data.delete(key); },
  };
}

describe('column preference writes (#823)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('writes nothing on mount: the value it just read stays as stored', () => {
    localStorage.setItem('platform:columns:v1:anon:t', JSON.stringify({ sizing: { a: 120 }, visibility: {}, pinning: { left: [], right: [] } }));
    const written = vi.spyOn(localStorage, 'setItem');
    renderHook(() => useColumnPreferences('t'));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(written).not.toHaveBeenCalled();
  });

  it('reads each stored left pin once, in first occurrence order', () => {
    localStorage.setItem('t', JSON.stringify({ pinning: { left: ['b', 'a', 'b', null, 'c', 'a'], right: ['_action', '_action'] } }));
    const { result } = renderHook(() => useColumnPreferences('t'));
    expect(result.current.preferences.pinning).toEqual({ left: ['b', 'a', 'c'], right: [] });
  });

  it('reads each browser key on reuse and keeps edits under that key (#2028 SHE-10)', () => {
    localStorage.setItem('b', JSON.stringify({ sizing: { b: 160 }, visibility: { b: false }, order: ['b'], pinning: { left: ['b'] } }));
    const { result, rerender } = renderHook(({ key }) => useColumnPreferences(key), { initialProps: { key: 'a' } });
    act(() => { result.current.onColumnVisibilityChange({ a: false }); });
    act(() => { result.current.onColumnSizingChange({ a: 140 }); });
    rerender({ key: 'b' });
    expect(result.current.preferences).toEqual({ sizing: { b: 160 }, visibility: { b: false }, order: ['b'], pinning: { left: ['b'], right: [] } });
    act(() => { result.current.onColumnOrderChange(['b', 'c']); });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:b')!).sizing).toEqual({ b: 160 });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:a')!).sizing).toEqual({ a: 140 });
    rerender({ key: 'unused' });
    expect(result.current.preferences.visibility).toEqual({});
  });

  it('a width drag is written once, 300 ms after its last change', () => {
    const written = vi.spyOn(localStorage, 'setItem');
    const { result } = renderHook(() => useColumnPreferences('t'));
    for (const width of [100, 110, 120, 130]) act(() => { result.current.onColumnSizingChange({ a: width }); });
    expect(written).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(300); });
    expect(written).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:t')!).sizing).toEqual({ a: 130 });
  });

  it('visibility and pin changes are written at once; a pending width is written on unmount', () => {
    const { result, unmount } = renderHook(() => useColumnPreferences('t'));
    act(() => { result.current.onColumnVisibilityChange({ a: false }); });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:t')!).visibility).toEqual({ a: false });
    act(() => { result.current.onColumnSizingChange({ a: 150 }); });
    unmount();
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:t')!).sizing).toEqual({ a: 150 });
  });

  it('a width waiting when the key changes is written to its own key (#823)', () => {
    const { result, rerender } = renderHook(({ key }) => useColumnPreferences(key), { initialProps: { key: 'a' } });
    act(() => { result.current.onColumnSizingChange({ c: 140 }); });
    rerender({ key: 'b' });
    act(() => { result.current.onColumnVisibilityChange({ c: false }); });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:a')!).sizing).toEqual({ c: 140 });
  });
});

describe('column order preference (#556a)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('reads an old object without order as [], keeps only string ids of a stored order', () => {
    localStorage.setItem('o', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }));
    expect(renderHook(() => useColumnPreferences('o')).result.current.preferences.order).toEqual([]);
    localStorage.setItem('o2', JSON.stringify({ order: ['b', 3, 'a', null] }));
    expect(renderHook(() => useColumnPreferences('o2')).result.current.preferences.order).toEqual(['b', 'a']);
  });

  it('an order change is written at once and reset clears it', () => {
    const { result } = renderHook(() => useColumnPreferences('o'));
    act(() => { result.current.onColumnOrderChange(['b', 'a']); });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:o')!).order).toEqual(['b', 'a']);
    act(() => { result.current.resetPreferences(); });
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:anon:o')!).order).toEqual([]);
  });
});
