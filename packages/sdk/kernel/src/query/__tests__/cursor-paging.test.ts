import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { classifyProtectedRead, initialCursorPaging, stepCursorPaging, type CursorPagingState } from '../cursor-paging';
import type { QueryStatus } from '../query';

type S = 'a' | 'b';
const start = initialCursorPaging<S>(['a', 'b']);
const run = (...events: Parameters<typeof stepCursorPaging<S>>[1][]) => events.reduce<CursorPagingState<S>>(stepCursorPaging, start);

describe('stepCursorPaging (#3549)', () => {
  it('pushes and pops each stack on its own, one new read per step', () => {
    const s = run({ type: 'next', stack: 'a', cursor: 'a1' }, { type: 'next', stack: 'b', cursor: 'b1' }, { type: 'next', stack: 'a', cursor: 'a2' }, { type: 'prev', stack: 'a' });
    expect(s.stacks).toEqual({ a: ['a1'], b: ['b1'] });
    expect(s.read).toBe(4);
  });

  it('ignores prev on a first page without a new read', () => {
    expect(run({ type: 'prev', stack: 'a' })).toBe(start);
  });

  it('restart clears every stack and the notice', () => {
    const s = run({ type: 'next', stack: 'a', cursor: 'a1' }, { type: 'next', stack: 'b', cursor: 'b1' }, { type: 'cursorInvalid', read: 2 }, { type: 'restart' });
    expect(s).toMatchObject({ stacks: { a: [], b: [] }, cursorResetNotice: false, read: 4 });
  });

  it('an invalid cursor of the current read restarts every stack once with the notice; a late one is ignored', () => {
    const paged = run({ type: 'next', stack: 'a', cursor: 'a1' }, { type: 'next', stack: 'b', cursor: 'b1' });
    const reset = stepCursorPaging(paged, { type: 'cursorInvalid', read: 2 });
    expect(reset).toMatchObject({ stacks: { a: [], b: [] }, cursorResetNotice: true, read: 3 });
    expect(stepCursorPaging(reset, { type: 'cursorInvalid', read: 2 })).toBe(reset);
  });

  it('the notice survives a retry of the same page and clears on the next step', () => {
    const reset = run({ type: 'next', stack: 'a', cursor: 'a1' }, { type: 'cursorInvalid', read: 1 });
    const retried = stepCursorPaging(reset, { type: 'retry' });
    expect(retried).toMatchObject({ cursorResetNotice: true, read: 3 });
    expect(stepCursorPaging(retried, { type: 'next', stack: 'a', cursor: 'a1' }).cursorResetNotice).toBe(false);
  });

  it('denied is fail-closed: it clears the notice, ignores paging until retry, and a late denial is ignored', () => {
    const denied = run({ type: 'next', stack: 'a', cursor: 'a1' }, { type: 'cursorInvalid', read: 1 }, { type: 'denied', read: 2 });
    expect(denied).toMatchObject({ denied: true, cursorResetNotice: false, read: 2 });
    for (const event of [{ type: 'next', stack: 'a', cursor: 'x' }, { type: 'prev', stack: 'a' }, { type: 'restart' }, { type: 'cursorInvalid', read: 2 }] as const) {
      expect(stepCursorPaging(denied, event)).toBe(denied);
    }
    expect(stepCursorPaging(denied, { type: 'retry' })).toMatchObject({ denied: false, read: 3 });
    expect(stepCursorPaging(start, { type: 'denied', read: 7 })).toBe(start);
  });
});

const response = (over: Partial<ApiResponse<number[]>>): ApiResponse<number[]> =>
  ({ outcome: 'ok', data: [1], assessments: [], trust: null, correlationId: 'c', ...over }) as ApiResponse<number[]>;
const classify = (status: QueryStatus, r: ApiResponse<number[]> | null, paged = false) =>
  classifyProtectedRead({ status, response: r }, paged, { empty: [] });

describe('classifyProtectedRead (#3549)', () => {
  it('shows data, an empty answer as the given empty value, and loading before an answer', () => {
    expect(classify('done', response({}))).toMatchObject({ status: 'answered', data: [1] });
    expect(classify('done', response({ outcome: 'empty', data: null }))).toMatchObject({ status: 'answered', data: [] });
    expect(classify('loading', null)).toMatchObject({ status: 'loading' });
  });

  it('never shows a kept answer while refreshing', () => {
    expect(classify('refreshing', response({}))).toMatchObject({ status: 'loading' });
  });

  it('hides and reports forbidden', () => {
    expect(classify('done', response({ outcome: 'forbidden', data: null }))).toMatchObject({ status: 'hidden', denied: true });
  });

  it('treats cursor_invalid as a restart only past the first page, otherwise as an error', () => {
    const invalid = response({ outcome: 'error', data: null, message: 'cursor_invalid' } as never);
    expect(classify('done', invalid, true)).toMatchObject({ status: 'hidden', cursorInvalid: true });
    expect(classify('done', invalid, false)).toMatchObject({ status: 'error', cursorInvalid: false });
    expect(classifyProtectedRead({ status: 'done', response: response({ outcome: 'error', data: null, message: 'gone' } as never) } as never, true, { empty: [], invalidCursorMessage: 'gone' }))
      .toMatchObject({ status: 'hidden', cursorInvalid: true });
  });

  it('keeps a page on other failures: error with the response', () => {
    const timeout = response({ outcome: 'timeout', data: null, message: 'client_timeout' } as never);
    expect(classify('done', timeout, true)).toMatchObject({ status: 'error', response: timeout });
  });
});
