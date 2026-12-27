import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { useColumnPreferences } from '../useColumnPreferences';
import { PanelPreviewContext } from '../../workspace/panelPreview';
let userId = 'alice';
vi.mock('@ap/kernel/host', async original => ({ ...await original<typeof import('@ap/kernel/host')>(), useHostPlatformSelectorOptional: <T,>(selector: (platform: { session: { user: { id: string } } }) => T) => selector({ session: { user: { id: userId } } }) }));
beforeEach(() => { userId = 'alice'; vi.stubGlobal('localStorage', memoryStorage()); vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('browser columns: migration and account ownership', () => {
  it('leaves a legacy key untouched in a preview and migrates it in the ordinary table', () => {
    const legacy = JSON.stringify({ sizing: { a: 135 } });
    const scoped = 'platform:columns:v1:alice:table';
    localStorage.setItem('table', legacy);
    const preview = renderHook(() => useColumnPreferences('table'), {
      wrapper: ({ children }: PropsWithChildren) => createElement(PanelPreviewContext.Provider, { value: true }, children),
    });
    preview.unmount();
    expect(localStorage.getItem('table')).toBe(legacy);
    expect(localStorage.getItem(scoped)).toBeNull();

    const table = renderHook(() => useColumnPreferences('table'));
    expect(table.result.current.preferences.sizing).toEqual({ a: 135 });
    expect(localStorage.getItem('table')).toBeNull();
    expect(JSON.parse(localStorage.getItem(scoped)!).sizing).toEqual({ a: 135 });
  });

  it('uses owned preferences in a preview without persisting column edits', () => {
    const scoped = 'platform:columns:v1:alice:table';
    const stored = JSON.stringify({ sizing: { a: 135 } });
    localStorage.setItem(scoped, stored);
    const preview = renderHook(() => useColumnPreferences('table'), {
      wrapper: ({ children }: PropsWithChildren) => createElement(PanelPreviewContext.Provider, { value: true }, children),
    });
    expect(preview.result.current.preferences.sizing).toEqual({ a: 135 });
    act(() => preview.result.current.onColumnSizingChange({ a: 175 }));
    preview.unmount();
    expect(localStorage.getItem(scoped)).toBe(stored);
  });

  it('migrates once, sanitizes columns, and deletes the legacy key', () => {
    localStorage.setItem('table', JSON.stringify({ visibility: { a: false }, sizing: { a: 130 }, order: ['a'] }));
    const { result, unmount } = renderHook(() => useColumnPreferences('table'));
    expect(result.current.preferences.visibility).toEqual({ a: false });
    expect(localStorage.getItem('table')).toBeNull();
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:alice:table')!).sizing).toEqual({ a: 130 });
    unmount();
    localStorage.setItem('table', JSON.stringify({ visibility: { b: false } }));
    expect(renderHook(() => useColumnPreferences('table')).result.current.preferences.visibility).toEqual({ a: false });
  });
  it('deletes malformed legacy JSON and uses defaults', () => {
    localStorage.setItem('table', '{broken');
    expect(renderHook(() => useColumnPreferences('table')).result.current.preferences.visibility).toEqual({});
    expect(localStorage.getItem('table')).toBeNull();
  });
  it('flushes pending widths to the original user and re-reads on account switches', () => {
    const { result, rerender } = renderHook(() => useColumnPreferences('table'));
    act(() => result.current.onColumnSizingChange({ a: 155 }));
    userId = 'bob'; rerender();
    expect(result.current.preferences.sizing).toEqual({});
    act(() => vi.advanceTimersByTime(300));
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:alice:table')!).sizing).toEqual({ a: 155 });
    expect(localStorage.getItem('platform:columns:v1:bob:table')).toBeNull();
    userId = 'alice'; rerender();
    expect(result.current.preferences.sizing).toEqual({ a: 155 });
  });

  it('keeps a memory-only hidden column when the account and table key resolve to the same browser key', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    });
    userId = 'team:one';
    const { result, rerender } = renderHook(({ key }) => useColumnPreferences(key), {
      initialProps: { key: 'measure' },
    });

    act(() => result.current.onColumnVisibilityChange({ a: false }));
    expect(result.current.preferences.visibility).toEqual({ a: false });
    expect(localStorage.getItem('platform:columns:v1:team:one:measure')).toBeNull();

    userId = 'team';
    rerender({ key: 'one:measure' });
    expect(result.current.preferences.visibility).toEqual({ a: false });
  });
});


it.each(['width', 'visibility'] as const)('keeps a %s edit with its owner when account rerender is batched before effects', edit => {
  const { result, rerender } = renderHook(() => useColumnPreferences('table'));
  act(() => {
    if (edit === 'width') result.current.onColumnSizingChange({ a: 177 });
    else result.current.onColumnVisibilityChange({ a: false });
    userId = 'bob';
    rerender();
  });
  act(() => vi.advanceTimersByTime(300));
  const original = JSON.parse(localStorage.getItem('platform:columns:v1:alice:table') ?? 'null');
  expect(original).toMatchObject(edit === 'width' ? { sizing: { a: 177 } } : { visibility: { a: false } });
  expect(localStorage.getItem('platform:columns:v1:bob:table')).toBeNull();
  expect(result.current.preferences.sizing).toEqual({});
  expect(result.current.preferences.visibility).toEqual({});
});

it.each(['none', 'read', 'write'] as const)('row 26 and browser row: merges another window’s fields after %s refusal', refusal => {
  const key = 'platform:columns:v1:alice:table';
  const a = renderHook(() => useColumnPreferences('table'));
  const b = renderHook(() => useColumnPreferences('table'));
  act(() => b.result.current.onColumnVisibilityChange({ b: false }));
  const method = refusal === 'read' ? 'getItem' : 'setItem';
  const failure = refusal === 'none' ? undefined : vi.spyOn(localStorage, method).mockImplementationOnce(() => { throw new Error('refused'); });
  act(() => a.result.current.onColumnSizingChange({ a: 170 }));
  act(() => vi.advanceTimersByTime(300));
  if (failure) {
    failure.mockRestore();
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ sizing: {}, visibility: { b: false } });
    act(() => a.result.current.onColumnVisibilityChange({ c: false }));
  }
  expect(a.result.current.preferences).toMatchObject({ sizing: { a: 170 }, visibility: refusal === 'none' ? {} : { c: false } });
  const visibility = refusal === 'none' ? { b: false } : { b: false, c: false };
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ sizing: { a: 170 }, visibility });
  expect(renderHook(() => useColumnPreferences('table')).result.current.preferences).toMatchObject({ sizing: { a: 170 }, visibility });
});

it('C4: a successful resize persists the legacy fields held after a refused migration', () => {
  const owned = 'platform:columns:v1:alice:table';
  localStorage.setItem('table', JSON.stringify({ visibility: { a: false }, sizing: { a: 130 } }));
  const refuse = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('refused'); });
  const table = renderHook(() => useColumnPreferences('table'));
  expect(localStorage.getItem('table')).toBeNull();
  expect(localStorage.getItem(owned)).toBeNull();
  expect(table.result.current.preferences).toMatchObject({ sizing: { a: 130 }, visibility: { a: false } });
  refuse.mockRestore();

  act(() => table.result.current.onColumnSizingChange(previous => ({ ...previous, b: 170 })));
  act(() => vi.advanceTimersByTime(300));
  table.unmount();

  const expected = { sizing: { a: 130, b: 170 }, visibility: { a: false } };
  expect(JSON.parse(localStorage.getItem(owned)!)).toMatchObject(expected);
  expect(renderHook(() => useColumnPreferences('table')).result.current.preferences).toMatchObject(expected);
});
