import type { ActionOutcome, ActionResponse } from '@ap/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createWriteAttempts, emptyWriteAttempts, reduceWriteAttempts } from '../write-attempts';

const kind = 'delete';
const id = 'a';
const start = { type: 'run', id, gen: 'g1', key: 'first', fingerprint: 'v1' } as const;
const sending = reduceWriteAttempts(emptyWriteAttempts, start);
const answer = (outcome: ActionOutcome): ActionResponse<null> => ({
  outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test',
});

describe('S1 write-attempt transitions', () => {
  it.each([
    ['ok', undefined],
    ['conflict', { phase: 'refused', outcome: 'conflict', fingerprint: 'v1', gen: 'g1' }],
    ['forbidden', { phase: 'refused', outcome: 'forbidden', fingerprint: 'v1', gen: 'g1' }],
    ['not_found', { phase: 'refused', outcome: 'not_found', fingerprint: 'v1', gen: 'g1' }],
    ['invalid', { phase: 'refused', outcome: 'invalid', fingerprint: 'v1', gen: 'g1' }],
    ['unknown', { phase: 'unknown', key: 'first', fingerprint: 'v1', gen: 'g1' }],
    ['error', { phase: 'unknown', key: 'first', fingerprint: 'v1', gen: 'g1' }],
  ] as const)('settles %s and advances counters only for ok', (outcome, record) => {
    const next = reduceWriteAttempts(sending, { type: 'settle', id, key: 'first', outcome });
    expect(next.records.get(id)).toEqual(record);
    expect(next.epoch).toBe(outcome === 'ok' ? 1 : 0);
    expect(next.done).toEqual(outcome === 'ok' ? { id, seq: 1 } : null);
  });

  it.each([
    ['rejection', () => Promise.reject(new Error('offline'))],
    ['synchronous throw', () => { throw new Error('offline'); }],
  ] as const)('settles a %s as unknown', async (_name, send) => {
    const store = createWriteAttempts();
    const onOk = vi.fn();
    await store.run(kind, id, { gen: 'g1', isCurrent: () => true, fingerprint: 'v1', send, onOk });
    expect(store.snapshot(kind).records.get(id)?.phase).toBe('unknown');
    expect(store.snapshot(kind)).toMatchObject({ epoch: 0, done: null });
    expect(onOk).not.toHaveBeenCalled();
  });

  it('protects a sending attempt from dismiss and a duplicate run', () => {
    expect(reduceWriteAttempts(sending, { type: 'dismiss', id })).toBe(sending);
    expect(reduceWriteAttempts(sending, { ...start, key: 'duplicate' })).toBe(sending);
  });

  it('drops settles with a different key or with no sending record', () => {
    expect(reduceWriteAttempts(sending, { type: 'settle', id, key: 'other', outcome: 'ok' })).toBe(sending);
    expect(reduceWriteAttempts(emptyWriteAttempts, { type: 'settle', id, key: 'first', outcome: 'ok' })).toBe(emptyWriteAttempts);
    const unknown = reduceWriteAttempts(sending, { type: 'settle', id, key: 'first', outcome: 'unknown' });
    expect(reduceWriteAttempts(unknown, { type: 'settle', id, key: 'first', outcome: 'ok' })).toBe(unknown);
  });

  it.each([
    ['unknown', 'v1', 'first', 'unknown'],
    ['unknown', 'v2', 'second', null],
    ['conflict', 'v1', 'second', 'conflict'],
    ['ok', 'v1', 'second', null],
  ] as const)('retries %s at %s with the right key and prior state', (outcome, fingerprint, key, prior) => {
    const settled = reduceWriteAttempts(sending, { type: 'settle', id, key: 'first', outcome });
    const next = reduceWriteAttempts(settled, { ...start, fingerprint, key: 'second' });
    expect(next.records.get(id)).toEqual({ phase: 'sending', gen: 'g1', fingerprint, key, prior });
  });

  it.each(['unknown', 'conflict'] as const)('dismisses a %s attempt', outcome => {
    const failed = reduceWriteAttempts(sending, { type: 'settle', id, key: 'first', outcome });
    expect(reduceWriteAttempts(failed, { type: 'dismiss', id }).records.has(id)).toBe(false);
  });

  it('checks generation at settle even before the old record is pruned', async () => {
    const store = createWriteAttempts();
    const onOk = vi.fn();
    let current = true;
    const pending = store.run(kind, id, {
      gen: 'g1', isCurrent: () => current, fingerprint: 'v1', send: async () => answer('ok'), onOk,
    });
    const before = store.snapshot(kind);
    current = false;
    await pending;
    expect(store.snapshot(kind)).toBe(before);
    expect(onOk).not.toHaveBeenCalled();
  });

  it('leaves other kinds and done identities intact on a snapshot update', async () => {
    const store = createWriteAttempts();
    const other = store.snapshot('other');
    const initial = store.snapshot(kind);
    expect(Object.isFrozen(initial)).toBe(true);
    expect(store.snapshot(kind)).toBe(initial);
    const onOk = vi.fn();
    await store.run(kind, id, { gen: 'g1', isCurrent: () => true, fingerprint: 'v1', send: async () => answer('ok'), onOk });
    const confirmed = store.snapshot(kind);
    expect(onOk).toHaveBeenCalledExactlyOnceWith(answer('ok'));
    expect(Object.isFrozen(confirmed)).toBe(true);
    store.confirm(kind);
    expect(store.snapshot(kind)).toMatchObject({ epoch: 2, done: { id, seq: 1 } });
    expect(store.snapshot(kind).done).toBe(confirmed.done);
    expect(store.snapshot('other')).toBe(other);
  });
});
