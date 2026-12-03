import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { classifyProtectedCursorRead, initialCursorPaging, stepCursorPaging } from '../cursor-paging';
import type { QueryStatus } from '../query';

type S = 'a' | 'b';
type State = ReturnType<typeof initialCursorPaging<S>>;
type Event = Parameters<typeof stepCursorPaging<S>>[1];
const start = initialCursorPaging<S>({ key: 'k', stacks: ['a', 'b'], epoch: 0 });
const run = (...events: Event[]) => events.reduce<State>(stepCursorPaging, start);
const forbiddenResponse = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'trace-1' } as unknown as ApiResponse<unknown>;
const bothPaged = (): State => run({ type: 'next', key: 'k', stack: 'a', cursor: 'a1' }, { type: 'next', key: 'k', stack: 'b', cursor: 'b1' });

describe('cursor paging state (#3549)', () => {
  it('pushes and pops each stack on its own, one new read per step', () => {
    const s = run({ type: 'next', key: 'k', stack: 'a', cursor: 'a1' }, { type: 'next', key: 'k', stack: 'b', cursor: 'b1' }, { type: 'next', key: 'k', stack: 'a', cursor: 'a2' }, { type: 'prev', key: 'k', stack: 'a' });
    expect(s.stacks).toEqual({ a: ['a1'], b: ['b1'] });
    expect(s.read).toBe(4);
  });

  it('ignores prev on a stack at page 1, also while another stack is paged', () => {
    expect(run({ type: 'prev', key: 'k', stack: 'a' })).toBe(start);
    const bPaged = run({ type: 'next', key: 'k', stack: 'b', cursor: 'b1' });
    expect(stepCursorPaging(bPaged, { type: 'prev', key: 'k', stack: 'a' })).toBe(bPaged);
  });

  it('restart clears populated stacks and the notice, as a new read', () => {
    const paged = bothPaged();
    expect(stepCursorPaging(paged, { type: 'restart', key: 'k' })).toMatchObject({ stacks: { a: [], b: [] }, cursorResetNotice: false, read: paged.read + 1 });
    const withNotice = stepCursorPaging(run({ type: 'next', key: 'k', stack: 'a', cursor: 'a1' }), { type: 'cursorInvalid', read: 1 });
    expect(withNotice.cursorResetNotice).toBe(true);
    expect(stepCursorPaging(withNotice, { type: 'restart', key: 'k' }).cursorResetNotice).toBe(false);
  });

  it('an invalid cursor of the current read past page 1 restarts every stack once with the notice; a late one is ignored', () => {
    const paged = bothPaged();
    const reset = stepCursorPaging(paged, { type: 'cursorInvalid', read: 2 });
    expect(reset).toMatchObject({ stacks: { a: [], b: [] }, cursorResetNotice: true, read: 3 });
    expect(stepCursorPaging(reset, { type: 'cursorInvalid', read: 2 })).toBe(reset);
  });

  it('ignores an invalid cursor when every stack is on page 1', () => {
    expect(stepCursorPaging(start, { type: 'cursorInvalid', read: 0 })).toBe(start);
  });

  it('the notice survives a retry of the same page and clears on the next step', () => {
    const reset = run({ type: 'next', key: 'k', stack: 'a', cursor: 'a1' }, { type: 'cursorInvalid', read: 1 });
    const retried = stepCursorPaging(reset, { type: 'retry', key: 'k' });
    expect(retried).toMatchObject({ cursorResetNotice: true, read: 3 });
    expect(stepCursorPaging(retried, { type: 'next', key: 'k', stack: 'a', cursor: 'a1' }).cursorResetNotice).toBe(false);
  });

  it('denied is fail-closed: it clears the notice, ignores paging until retry, and an older or newer denial is ignored', () => {
    const denied = run({ type: 'next', key: 'k', stack: 'a', cursor: 'a1' }, { type: 'cursorInvalid', read: 1 }, { type: 'denied', read: 2, response: forbiddenResponse });
    expect(denied).toMatchObject({ denial: forbiddenResponse, cursorResetNotice: false, read: 2 });
    for (const event of [{ type: 'next', key: 'k', stack: 'a', cursor: 'x' }, { type: 'prev', key: 'k', stack: 'a' }, { type: 'cursorInvalid', read: 2 }] as const) {
      expect(stepCursorPaging(denied, event)).toBe(denied);
    }
    expect(stepCursorPaging(denied, { type: 'retry', key: 'k' })).toMatchObject({ denial: null, read: 3 });
    const paged = bothPaged();
    expect(stepCursorPaging(paged, { type: 'denied', read: 1, response: forbiddenResponse })).toBe(paged);
    expect(stepCursorPaging(start, { type: 'denied', read: 7, response: forbiddenResponse })).toBe(start);
  });

  it('a restart while denied drops the cursors and stays closed, so the retry reads page 1', () => {
    const denied = stepCursorPaging(bothPaged(), { type: 'denied', read: 2, response: forbiddenResponse });
    const restarted = stepCursorPaging(denied, { type: 'restart', key: 'k' });
    expect(restarted).toMatchObject({ denial: forbiddenResponse, stacks: { a: [], b: [] }, read: 2 });
    expect(stepCursorPaging(restarted, { type: 'retry', key: 'k' })).toMatchObject({ denial: null, stacks: { a: [], b: [] }, read: 3 });
  });

  it('an invalidation is a new read generation: reports of the earlier one are ignored', () => {
    const paged = bothPaged();
    const refreshed = stepCursorPaging(paged, { type: 'sync', key: 'k', stacks: ['a', 'b'], epoch: 1 });
    expect(refreshed).toMatchObject({ stacks: paged.stacks, read: paged.read + 1, epoch: 1 });
    expect(stepCursorPaging(refreshed, { type: 'denied', read: paged.read, response: forbiddenResponse })).toBe(refreshed);
    expect(stepCursorPaging(refreshed, { type: 'cursorInvalid', read: paged.read })).toBe(refreshed);
    expect(stepCursorPaging(refreshed, { type: 'sync', key: 'k', stacks: ['a', 'b'], epoch: 1 })).toBe(refreshed);
  });

  it('a new identity or stack roster starts over: page 1, open, no notice, a new read', () => {
    const denied = stepCursorPaging(bothPaged(), { type: 'denied', read: 2, response: forbiddenResponse });
    expect(stepCursorPaging(denied, { type: 'sync', key: 'k2', stacks: ['a', 'b'], epoch: 0 }))
      .toMatchObject({ key: 'k2', stacks: { a: [], b: [] }, denial: null, cursorResetNotice: false, read: 3 });
    const grown = stepCursorPaging(bothPaged(), { type: 'sync', key: 'k3', stacks: ['a', 'b', 'c'] as S[], epoch: 0 });
    expect(grown.stacks).toEqual({ a: [], b: [], c: [] });
  });

  it('ignores navigation issued for an earlier identity or for a stack the roster no longer has', () => {
    const moved = stepCursorPaging(bothPaged(), { type: 'sync', key: 'k2', stacks: ['a'] as S[], epoch: 0 });
    for (const event of [
      { type: 'next', key: 'k', stack: 'a', cursor: 'x' }, { type: 'prev', key: 'k', stack: 'a' }, { type: 'restart', key: 'k' }, { type: 'retry', key: 'k' },
      { type: 'next', key: 'k2', stack: 'b', cursor: 'x' }, { type: 'prev', key: 'k2', stack: 'b' },
    ] as const) {
      expect(stepCursorPaging(moved, event)).toBe(moved);
    }
  });

  it('an invalidation while closed keeps the list closed without a new read', () => {
    const denied = stepCursorPaging(bothPaged(), { type: 'denied', read: 2, response: forbiddenResponse });
    expect(stepCursorPaging(denied, { type: 'sync', key: 'k', stacks: ['a', 'b'], epoch: 1 })).toMatchObject({ denial: forbiddenResponse, read: 2, epoch: 1 });
  });
});

const response = (over: Partial<ApiResponse<number[]>>): ApiResponse<number[]> =>
  ({ outcome: 'ok', data: [1], assessments: [], trust: null, correlationId: 'c', ...over }) as ApiResponse<number[]>;
const classify = (status: QueryStatus, r: ApiResponse<number[]> | null, { paged = false, ready = true } = {}) =>
  classifyProtectedCursorRead({ status, response: r }, { ready, paged }, { empty: [] });

describe('classifyProtectedCursorRead (#3549)', () => {
  it('shows data with its envelope, an empty answer as the given empty value, and loading before an answer', () => {
    const ok = response({});
    expect(classify('done', ok)).toEqual({ status: 'answered', data: [1], response: ok });
    expect(classify('done', response({ outcome: 'empty', data: null }))).toMatchObject({ status: 'answered', data: [] });
    expect(classify('loading', null)).toEqual({ status: 'loading' });
  });

  it('never shows a kept answer while refreshing or while the read is not ready', () => {
    expect(classify('refreshing', response({}))).toEqual({ status: 'loading' });
    expect(classify('done', response({}), { ready: false })).toEqual({ status: 'loading' });
  });

  it('reports forbidden with its response', () => {
    const forbidden = response({ outcome: 'forbidden', data: null });
    expect(classify('done', forbidden)).toEqual({ status: 'denied', response: forbidden });
  });

  it('treats cursor_invalid as a restart only past the first page, otherwise as an error', () => {
    const invalid = response({ outcome: 'error', data: null, message: 'cursor_invalid' } as never);
    expect(classify('done', invalid, { paged: true })).toEqual({ status: 'restarting' });
    expect(classify('done', invalid)).toEqual({ status: 'error', response: invalid });
    const gone = response({ outcome: 'error', data: null, message: 'gone' } as never);
    expect(classifyProtectedCursorRead({ status: 'done', response: gone }, { ready: true, paged: true }, { empty: [], invalidCursorMessage: 'gone' }))
      .toEqual({ status: 'restarting' });
  });

  it('keeps a page on other failures: error with the response', () => {
    const timeout = response({ outcome: 'timeout', data: null, message: 'client_timeout' } as never);
    expect(classify('done', timeout, { paged: true })).toEqual({ status: 'error', response: timeout });
  });
});
