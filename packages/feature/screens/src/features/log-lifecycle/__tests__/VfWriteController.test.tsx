import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleApi, WriteResult } from '../contracts';
import { postSaveItemId, useVfWriteController, type VfWriteController, type VfWriteControllerOptions } from '../VfWriteController';
import type { VfBinding } from '../VfReview.types';

afterEach(cleanup);

const binding: VfBinding = {
  verdictRevision: 'revision-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const saved: WriteResult = { outcome: 'ok', data: {}, version: '1', fieldErrors: [] };

/** The controller in a bare host: only the action slot is rendered, so no panel, scanner or list read exists. */
function mountController(options?: VfWriteControllerOptions['afterSave'] | {
  afterSave?: VfWriteControllerOptions['afterSave'];
  reply?: WriteResult;
  onWithdraw?: VfWriteControllerOptions['onWithdraw'];
  onDecisionRefused?: VfWriteControllerOptions['onDecisionRefused'];
}) {
  const config = typeof options === 'string' || options === undefined ? { afterSave: options } : options;
  const decide = vi.fn(async () => config.reply ?? saved);
  const api: LifecycleApi = {
    // The controller reads nothing itself; the list read a scan starts lives in the Round panel's scanner.
    useRead: vi.fn() as unknown as LifecycleApi['useRead'],
    useAction: () => ({ pending: false, run: decide }),
  };
  const current: { value: VfWriteController | null } = { value: null };
  function Host() {
    const writes = useVfWriteController({
      api, target: { roundId: 'round', requestId: 'request', attemptId: 'attempt' },
      sessionGeneration: 'gen', workspaceId: 'ws', epoch: 0, onWithdraw: config.onWithdraw ?? vi.fn(),
      ...(config.onDecisionRefused ? { onDecisionRefused: config.onDecisionRefused } : {}),
      ...(config.afterSave ? { afterSave: config.afterSave } : {}),
    });
    current.value = writes;
    return writes.slot;
  }
  render(<Host />);
  const writes = () => {
    if (!current.value) throw new Error('controller not mounted');
    return current.value;
  };
  return { writes, decide };
}

async function save(writes: () => VfWriteController) {
  await act(async () => {
    writes().submit('VF-002', 'confirm', '확인했습니다', { expectedVersion: 0, binding });
    await Promise.resolve();
  });
}

describe('useVfWriteController afterSave (#3809 P4)', () => {
  it('settle: a saved decision ends settled on that item with no scan, and a later pending answer starts none', async () => {
    const { writes, decide } = mountController('settle');
    const readsBefore = writes().reads;

    await save(writes);

    expect(decide).toHaveBeenCalledTimes(1);
    // The receipt belongs to the saved item; the detail re-read is the same as with the scan.
    expect(writes().postSave).toEqual({ kind: 'settled', itemId: 'VF-002', completionValid: false, rescanTried: false });
    expect(postSaveItemId(writes().postSave)).toBe('VF-002');
    expect(writes().reads).toBe(readsBefore + 1);
    expect(writes().write('VF-002')).toBeNull();

    // A read that still reports pending items must not turn the receipt into a next-item scan in a host without a scanner.
    act(() => writes().observeRead(3, true));
    expect(writes().postSave?.kind).toBe('settled');
  });

  it.each([
    ['default', undefined],
    ['scan', 'scan'],
  ] as const)('%s: a saved decision starts the next-item scan as today', async (_case, afterSave) => {
    const { writes } = mountController(afterSave);

    await save(writes);

    expect(writes().postSave).toMatchObject({ kind: 'scanning', fromItemId: 'VF-002', rescanTried: false });
  });
});

describe('useVfWriteController onDecisionRefused (#3933 C4)', () => {
  it.each([
    ['forbidden', { outcome: 'forbidden', data: null, version: null, fieldErrors: [] }],
    ['invalid/round_closed', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['roundId'], code: 'round_closed' }] }],
    ['invalid/supersedes_mismatch', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }] }],
    ['invalid/item_not_decidable', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['itemId'], code: 'item_not_decidable' }] }],
    ['invalid/binding_stale', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }] }],
    ['invalid/decision_id_reused', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['idempotencyKey'], code: 'decision_id_reused' }] }],
    ['error/idempotency_key_reuse', { outcome: 'error', data: null, version: null, message: 'idempotency_key_reuse', fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] }],
  ] as const)('notifies onDecisionRefused on %s', async (_label, reply) => {
    const onDecisionRefused = vi.fn();
    const { writes } = mountController({ reply: reply as WriteResult, onDecisionRefused });

    await save(writes);

    expect(onDecisionRefused).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ok', saved],
    ['unknown', { outcome: 'unknown', data: null, version: null, message: 'timeout', fieldErrors: [] }],
    ['not_found', { outcome: 'not_found', data: null, version: null, fieldErrors: [] }],
    ['error/generic', { outcome: 'error', data: null, version: null, message: 'server_error', fieldErrors: [] }],
  ] as const)('does not notify onDecisionRefused on %s', async (_label, reply) => {
    const onDecisionRefused = vi.fn();
    const { writes } = mountController({ reply: reply as WriteResult, onDecisionRefused });

    await save(writes);

    expect(onDecisionRefused).not.toHaveBeenCalled();
  });
});
