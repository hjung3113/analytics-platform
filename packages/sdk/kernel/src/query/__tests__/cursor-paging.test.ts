import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { classifyProtectedCursorRead, initialCursorPaging, stepCursorPaging } from '../cursor-paging';
import type { QueryStatus } from '../query';

const stacks = ['a', 'b'] as const;
const empty = { a: [], b: [] };
type Stack = typeof stacks[number];
const unknown = 'unknown' as Stack; // A JavaScript caller can supply a name outside the roster.
const reduce = stepCursorPaging<Stack, number[]>;
const start = initialCursorPaging<Stack, number[]>({ access: 'scope-a', list: 'filter-a', stacks });
const bothPaged = { ...start, stacks: { a: ['a2'], b: ['b2'] }, step: 2, notice: true };
const response = (fields: Partial<ApiResponse<number[]>> = {}): ApiResponse<number[]> =>
  ({ outcome: 'ok', data: [1], assessments: [], trust: null, correlationId: 'trace', ...fields }) as ApiResponse<number[]>;
const forbidden = response({ outcome: 'forbidden', data: null });
const closed = { ...bothPaged, denial: forbidden };

describe('cursor paging reducer', () => {
  it('G2/N1 moves only the named stack and increments step only on effective navigation', () => {
    const a = reduce(start, { type: 'next', step: 0, stack: 'a', cursor: 'a2' });
    expect(a).toMatchObject({ stacks: { a: ['a2'], b: [] }, step: 1 });
    expect(reduce(a, { type: 'prev', step: 1, stack: 'b' })).toBe(a);
    expect(reduce(a, { type: 'next', step: 1, stack: unknown, cursor: 'x' })).toBe(a);
    expect(reduce(a, { type: 'prev', step: 1, stack: unknown })).toBe(a);
    const b = reduce(a, { type: 'next', step: 1, stack: 'b', cursor: 'b2' });
    expect(b).toMatchObject({ stacks: bothPaged.stacks, step: 2 });
    const popA = reduce(b, { type: 'prev', step: 2, stack: 'a' });
    expect(popA).toMatchObject({ stacks: { a: [], b: ['b2'] }, step: 3 });
    expect(reduce(popA, { type: 'prev', step: 3, stack: 'b' })).toMatchObject({ stacks: empty, step: 4 });
  });

  it.each([
    { type: 'next', stack: 'a', cursor: 'a3' },
    { type: 'prev', stack: 'a' },
    { type: 'retry' },
    { type: 'denied', response: forbidden },
    { type: 'cursorInvalid' },
    { type: 'bind', access: 'scope-b', list: 'filter-b', stacks },
  ] as const)('G3 rejects stale and future $type events', event => {
    for (const step of [1, 3]) {
      expect(reduce(bothPaged, { ...event, step })).toBe(bothPaged);
    }
  });

  it.each([bothPaged, closed])('B1 resets both stacks and keeps the current denial on filter changes (%#)', state => {
    const bound = reduce(state, { type: 'bind', step: 2, access: 'scope-a', list: 'filter-b', stacks });
    expect(bound).toEqual({ ...state, list: 'filter-b', stacks: empty, step: 3, notice: false });
    expect(reduce(bound, { type: 'bind', step: 3, access: 'scope-a', list: 'filter-b', stacks })).toBe(bound);
  });

  it('B2 returns to page 1, open and without notice on access changes', () => {
    expect(reduce(closed, { type: 'bind', step: 2, access: 'scope-b', list: 'filter-b', stacks }))
      .toEqual({ access: 'scope-b', list: 'filter-b', stacks: empty, step: 3, denial: null, notice: false });
  });

  it('D1/D3 stores a denial and ignores further denials and navigation', () => {
    const denied = reduce(bothPaged, { type: 'denied', step: 2, response: forbidden });
    expect(denied).toEqual({ ...bothPaged, denial: forbidden, notice: false });
    expect(reduce(denied, { type: 'denied', step: 2, response: { ...forbidden, correlationId: 'second' } })).toBe(denied);
    expect(reduce(denied, { type: 'next', step: 2, stack: 'a', cursor: 'a3' })).toBe(denied);
    expect(reduce(denied, { type: 'prev', step: 2, stack: 'b' })).toBe(denied);
  });

  it('D2 retries the same page, reopening the list and preserving the notice', () => {
    expect(reduce(closed, { type: 'retry', step: 2 }))
      .toEqual({ ...closed, denial: null, step: 3 });
  });

  it('C1/C2 resets both stacks when any is paged and ignores the reset on page 1', () => {
    const paged = { ...bothPaged, stacks: { a: [], b: ['b2'] }, notice: false };
    expect(reduce(paged, { type: 'cursorInvalid', step: 2 }))
      .toEqual({ ...paged, stacks: empty, step: 3, notice: true });
    expect(reduce(start, { type: 'cursorInvalid', step: 0 })).toBe(start);
  });

  it('C3 keeps the notice on retry and clears it on navigation, filter change or denial', () => {
    const noticed = { ...start, notice: true };
    expect(reduce(noticed, { type: 'retry', step: 0 }).notice).toBe(true);
    expect(reduce(noticed, { type: 'next', step: 0, stack: 'a', cursor: 'a2' }).notice).toBe(false);
    expect(reduce(bothPaged, { type: 'prev', step: 2, stack: 'a' }).notice).toBe(false);
    expect(reduce(noticed, { type: 'bind', step: 0, access: 'scope-a', list: 'filter-b', stacks }).notice).toBe(false);
    expect(reduce(noticed, { type: 'denied', step: 0, response: forbidden }).notice).toBe(false);
  });
});

const missing = [{ key: 'required.filter', label: { ko: '필터', en: 'Filter' } }];
const classify = (status: QueryStatus, envelope: ApiResponse<number[]> | null, options = {}) =>
  classifyProtectedCursorRead({ status, response: envelope, missing }, {
    ready: true, paged: false, notice: false, empty: [], ...options,
  });

describe('protected cursor answer classifier', () => {
  it('classifies an answer, empty fallback and waiting for the first answer', () => {
    const ok = response();
    const emptyResponse = response({ outcome: 'empty', data: null });
    expect(classify('done', ok)).toEqual({ status: 'answered', data: [1], response: ok, cursorReset: false });
    expect(classify('done', emptyResponse)).toEqual({ status: 'answered', data: [], response: emptyResponse, cursorReset: false });
    expect(classify('loading', null)).toEqual({ status: 'loading' });
  });

  it('R1/R2 withdraws a retained answer when unready or refreshing', () => {
    expect(classify('refreshing', response())).toEqual({ status: 'loading' });
    expect(classify('done', response(), { ready: false })).toEqual({ status: 'loading' });
  });

  it('reports forbidden with its response', () => {
    expect(classify('done', forbidden)).toEqual({ status: 'denied', response: forbidden });
  });

  it('recognizes invalid cursors only on paged reads and supports custom codes', () => {
    const invalid = response({ outcome: 'error', data: null, message: 'cursor_invalid' });
    const gone = response({ outcome: 'error', data: null, message: 'gone' });
    expect(classify('done', invalid, { paged: true })).toEqual({ status: 'cursorInvalid' });
    expect(classify('done', invalid)).toEqual({ status: 'error', response: invalid });
    expect(classify('done', gone, { paged: true, invalidCursorMessage: 'gone' })).toEqual({ status: 'cursorInvalid' });
  });

  it('reports other failures with their response', () => {
    const timeout = response({ outcome: 'timeout', data: null, message: 'client_timeout' });
    expect(classify('done', timeout, { paged: true })).toEqual({ status: 'error', response: timeout });
    const missingOk = response({ data: null });
    expect(classify('done', missingOk)).toEqual({ status: 'error', response: missingOk });
  });

  it('R1 surfaces the missing requirements when idle', () => {
    expect(classify('idle', response(), { ready: false })).toEqual({ status: 'idle', missing });
  });

  it('C3 exposes cursorReset only with an answered result', () => {
    expect(classify('done', response(), { notice: true })).toMatchObject({ cursorReset: true });
    expect(classify('done', forbidden, { notice: true })).not.toHaveProperty('cursorReset');
    expect(classify('loading', null, { notice: true })).not.toHaveProperty('cursorReset');
    expect(classify('idle', null, { notice: true })).not.toHaveProperty('cursorReset');
    expect(classify('done', response({ outcome: 'error' }), { notice: true })).not.toHaveProperty('cursorReset');
  });
});
