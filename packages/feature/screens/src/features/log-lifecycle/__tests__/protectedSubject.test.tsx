// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ReadState } from '../contracts';
import { assertSubject, evaluateSubject, proveRead, requireRight, type ProtectedRead } from '../readAdmission';
import { useSubject } from '../protectedSubject';

function read(outcome: ProtectedRead['outcome'], { value, gateClosed = false, retry = vi.fn() }: {
  value?: string;
  gateClosed?: boolean;
  retry?: () => void;
} = {}): ReadState<string> {
  return { status: outcome === 'pending' ? 'loading' : 'done', data: value ?? null, retry,
    protection: { key: 'fixture', outcome, gateClosed, refreshEpoch: 0 } };
}
const exact = (value: string | null) => value === 'A' ? value : null;

it('subject proofs classify held proving blocked and lost and retry all eligible reads', () => {
  const held = proveRead(read('answered', { value: 'A' }), exact);
  const proving = proveRead(read('pending', { value: 'A' }), exact);
  const closed = proveRead(read('answered', { value: 'A', gateClosed: true }), exact);
  const first = vi.fn();
  const second = vi.fn();
  const cancelled = proveRead(read('blocked', { retry: second }), exact);
  const failed = proveRead(read('blocked', { retry: first, value: 'A' }), exact);

  expect(evaluateSubject('A', held).value).toBe('A');
  expect(evaluateSubject('A', held, proving)).toMatchObject({ value: null, keepsHeldOutput: true, isLost: false });
  expect(evaluateSubject('A', held, closed)).toMatchObject({ value: null, keepsHeldOutput: false, gateClosed: true });
  const blocked = evaluateSubject('A', held, failed, cancelled, failed, closed);
  expect(blocked).toMatchObject({ value: null, keepsHeldOutput: false, isLost: false, gateClosed: true });
  blocked.retry();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);

  const lost = evaluateSubject('A', held, proving, failed, requireRight(false));
  expect(lost).toMatchObject({ isLost: true, keepsHeldOutput: false, value: null });
  lost.retry();
  expect(first).toHaveBeenCalledTimes(1);
  expect(evaluateSubject('A', proveRead(read('answered', { value: 'B' }), exact)).isLost).toBe(true);
  expect(evaluateSubject('A', proveRead(read('empty'), exact)).isLost).toBe(true);
  expect(evaluateSubject('A', proveRead(read('empty'), (_, empty) => empty ? [] : null)).value).toEqual([]);
});

it('captured send waits on newer committed proof and discards after key change or unmount', () => {
  const held = proveRead(read('answered', { value: 'A' }), exact);
  const pending = proveRead(read('pending'), exact);
  const lost = proveRead(read('lost'), exact);
  const { result, rerender, unmount } = renderHook(useSubject<string>, { initialProps: evaluateSubject('A', held) });
  const captured = result.current.send;
  const dispatched = vi.fn();
  rerender(evaluateSubject('A', pending));
  expect(result.current.send).toBe(captured);
  expect(captured(dispatched)).toBe('wait');
  expect(dispatched).not.toHaveBeenCalled();
  rerender(evaluateSubject('A', held));
  expect(captured(dispatched)).toBe('send');
  expect(dispatched).toHaveBeenCalledWith('A');

  rerender(evaluateSubject('B', held));
  rerender(evaluateSubject('A', held));
  expect(captured(dispatched)).toBe('discard');
  const beforeLoss = result.current.send;
  rerender(evaluateSubject('A', lost));
  rerender(evaluateSubject('A', held));
  expect(beforeLoss(dispatched)).toBe('discard');
  const beforeUnmount = result.current.send;
  unmount();
  expect(beforeUnmount(dispatched)).toBe('discard');
  expect(dispatched).toHaveBeenCalledTimes(1);
});

it.each([undefined, null, { key: 'A', isHeld: true, value: 'A' }])('rejects an unissued protected handle (%j)', handle => {
  expect(() => assertSubject(handle)).toThrow('Protected lifecycle entry requires a valid subject');
});
