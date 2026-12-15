import { describe, expect, it, vi } from 'vitest';
import { evaluateSubject, isReadPending, proveRead } from '../readAdmission';
import { fixtureRead } from './presentation';

const match = (value: { id: string } | null) => value?.id === 'p1' ? value : null;

describe('protected lifecycle proofs', () => {
  it('requires a settled exact answer and rejects missing or mismatched proof', () => {
    const matched = { status: 'done', data: { id: 'p1' }, retry: vi.fn() } as const;
    expect(proveRead(matched, match).kind).toBe('lost');
    expect(proveRead(fixtureRead(matched, 'p1'), match).kind).toBe('held');
    expect(proveRead(fixtureRead({ ...matched, refreshing: true }, 'p1'), match).kind).toBe('proving');
    expect(proveRead(fixtureRead<{ id: string }>({ ...matched, data: null }, 'p1'), match).kind).toBe('lost');
    expect(proveRead(fixtureRead({ ...matched, data: { id: 'other' } }, 'p1'), match).kind).toBe('lost');
    expect(proveRead(fixtureRead({ ...matched, status: 'error', denied: true }, 'p1'), match).kind).toBe('lost');
  });

  it('withholds while proving and retries only independently blocked reads', () => {
    const first = vi.fn();
    const second = vi.fn();
    const held = proveRead(fixtureRead({ status: 'done', data: { id: 'p1' } }, 'p1'), match);
    const pending = proveRead(fixtureRead<{ id: string }>({ status: 'loading', data: null }, 'p2'), match);
    const lost = proveRead(fixtureRead<{ id: string }>({ status: 'done', data: null }, 'p3'), match);
    const blockedA = proveRead(fixtureRead<{ id: string }>({ status: 'error', data: null, retry: first }, 'p4'), match);
    const blockedB = proveRead(fixtureRead<{ id: string }>({ status: 'error', data: null, retry: second }, 'p5'), match);
    const closed = proveRead(fixtureRead({ status: 'done', data: { id: 'p1' } }, 'p6', false), match);

    expect(evaluateSubject('subject', held, held).value).toEqual({ id: 'p1' });
    expect(evaluateSubject('subject', held, pending)).toMatchObject({ isHeld: false, keepsHeldOutput: true, value: null });
    expect(evaluateSubject('subject', held, closed)).toMatchObject({ gateClosed: true, keepsHeldOutput: false, value: null });
    const blocked = evaluateSubject('subject', held, blockedA, blockedB, blockedA);
    expect(blocked).toMatchObject({ isHeld: false, keepsHeldOutput: false, isLost: false, value: null });
    blocked.retry();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    const terminal = evaluateSubject('subject', pending, lost, blockedA);
    expect(terminal).toMatchObject({ isLost: true, keepsHeldOutput: false, value: null });
    terminal.retry();
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('treats any loading or refreshing read as pending for title display, including cached losses', () => {
    expect(isReadPending({ status: 'loading' })).toBe(true);
    expect(isReadPending({ status: 'loading', refreshing: true })).toBe(true);
    expect(isReadPending({ status: 'done', refreshing: true })).toBe(true);
    expect(isReadPending({ status: 'error', refreshing: true })).toBe(true);
    expect(isReadPending({ status: 'done', refreshing: false })).toBe(false);
    expect(isReadPending({ status: 'done' })).toBe(false);
    expect(isReadPending({ status: 'error', refreshing: false })).toBe(false);
    expect(isReadPending({ status: 'error' })).toBe(false);
  });

});
