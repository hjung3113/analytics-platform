import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCursorWalk, type CursorWalkRead } from '../../index';

type Page = { rows: string[]; older?: string };
const done = (data: Page | null, extra: Partial<CursorWalkRead<Page>> = {}): CursorWalkRead<Page> => ({ status: 'done', data, retry: vi.fn(), ...extra });

/** `answers[cursor]` is what the menu's read answers for that later page; the first page is a prop. */
function setup(first: CursorWalkRead<Page>, answers: Record<string, CursorWalkRead<Page>>, newestFirst = true) {
  const asked: (string | undefined)[] = [];
  const hook = renderHook(({ binding, first: firstRead }) => useCursorWalk<Page, string>({
    binding, first: firstRead, newestFirst,
    useNext: cursor => { asked.push(cursor); return cursor === undefined ? { status: 'loading', data: null, retry: vi.fn() } : answers[cursor]!; },
    select: page => ({ rows: page.rows, cursor: page.older }),
  }), { initialProps: { binding: 'all' as unknown, first } });
  return { ...hook, asked };
}

describe('useCursorWalk', () => {
  it('reads older pages on request and returns rows oldest first', () => {
    const t = setup(done({ rows: ['c', 'd'], older: 'p2' }), { p2: done({ rows: ['a', 'b'] }) });
    expect(t.result.current.rows).toEqual(['c', 'd']);
    act(() => t.result.current.load());
    expect(t.asked).toContain('p2');
    expect(t.result.current.rows).toEqual(['a', 'b', 'c', 'd']);
    expect(t.result.current.cursor).toBeUndefined();
  });

  it('drops the later pages when the binding changes', () => {
    const t = setup(done({ rows: ['c'], older: 'p2' }), { p2: done({ rows: ['a'] }) });
    act(() => t.result.current.load());
    expect(t.result.current.rows).toEqual(['a', 'c']);
    t.rerender({ binding: 'comment', first: done({ rows: ['x'], older: 'p2' }) });
    expect(t.result.current.rows).toEqual(['x']);
  });

  it.each([
    ['denied', done(null, { denied: true })],
    ['hidden', done(null)],
  ] as const)('ends the walk as %s when a later page answers so', (blocked, later) => {
    const t = setup(done({ rows: ['c'], older: 'p2' }), { p2: later });
    act(() => t.result.current.load());
    expect(t.result.current).toMatchObject({ blocked, rows: [], loading: false, error: false });
  });

  it('ends the walk as hidden when a later page is refused by accept', () => {
    const asked: (string | undefined)[] = [];
    const first = done({ rows: ['c'], older: 'p2' });
    const { result } = renderHook(() => useCursorWalk<Page, string>({
      binding: 'all', first, select: page => ({ rows: page.rows, cursor: page.older }), accept: page => !page.rows.includes('other'),
      useNext: cursor => { asked.push(cursor); return cursor === undefined ? { status: 'loading', data: null, retry: vi.fn() } : done({ rows: ['other'] }); },
    }));
    act(() => result.current.load());
    expect(result.current).toMatchObject({ blocked: 'hidden', rows: [] });
  });

  it('restart drops the later pages and reads the first page again', () => {
    const first = done({ rows: ['c'], older: 'p2' });
    const t = setup(first, { p2: done({ rows: ['a'] }) });
    act(() => t.result.current.load());
    expect(t.result.current.rows).toEqual(['a', 'c']);
    act(() => t.result.current.restart());
    expect(first.retry).toHaveBeenCalledTimes(1);
    expect(t.result.current.rows).toEqual(['c']);
  });

  it('shows nothing while the first page is unreadable', () => {
    const t = setup(done({ rows: ['c'], older: 'p2' }), { p2: done({ rows: ['a'] }) });
    t.rerender({ binding: 'all', first: done(null, { denied: true }) });
    expect(t.result.current).toMatchObject({ rows: [], cursor: undefined });
  });

  it('starts again from the first page when the cursor is no longer accepted', () => {
    const first = done({ rows: ['c'], older: 'p2' });
    const t = setup(first, { p2: { status: 'error', data: null, code: 'cursor_invalid', retry: vi.fn() } });
    act(() => t.result.current.load());
    expect(first.retry).toHaveBeenCalledTimes(1);
    expect(t.result.current.rows).toEqual(['c']);
    expect(t.result.current.error).toBe(false);
  });

  it('reports another failure of a later page for a retry', () => {
    const retry = vi.fn();
    const t = setup(done({ rows: ['c'], older: 'p2' }), { p2: { status: 'error', data: null, code: 'client_timeout', retry } });
    act(() => t.result.current.load());
    expect(t.result.current).toMatchObject({ error: true, loading: false, rows: ['c'] });
    t.result.current.retry();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
