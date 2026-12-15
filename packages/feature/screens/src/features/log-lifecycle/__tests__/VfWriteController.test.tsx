import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleApi, WriteResult } from '../contracts';
import { postSaveItemId, useVfWriteController, type VfWriteController, type VfWriteControllerOptions } from '../VfWriteController';
import { useSubject } from '../protectedSubject';
import { evaluateSubject, proveRead } from '../readAdmission';
import { RoundWriteHold } from '../roundHold';
import type { VfBinding } from '../VfReview.types';

afterEach(cleanup);

const binding: VfBinding = {
  verdictRevision: 'revision-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const saved: WriteResult = { outcome: 'ok', data: {}, version: '1', fieldErrors: [] };

/** The controller in a bare host: only the action slot is rendered, so no panel, scanner or list read exists. */
function mountController(afterSave?: VfWriteControllerOptions['afterSave'], response: WriteResult = saved, canDispatch?: () => boolean) {
  const decide = vi.fn(async () => response);
  const api: LifecycleApi = {
    // The controller reads nothing itself; the list read a scan starts lives in the Round panel's scanner.
    useRead: vi.fn() as unknown as LifecycleApi['useRead'],
    useAction: () => ({ pending: false, run: decide }),
  };
  const current: { value: VfWriteController | null } = { value: null };
  function Host() {
    const writes = useVfWriteController({
      api, target: { roundId: 'round', requestId: 'request', attemptId: 'attempt' },
      sessionGeneration: 'gen', workspaceId: 'ws', epoch: 0, onWithdraw: vi.fn(),
      ...(afterSave ? { afterSave } : {}),
    });
    current.value = writes;
    return writes.slot;
  }
  render(canDispatch
    ? <RoundWriteHold.Provider value={{ locked: false, canDispatch }}><Host /></RoundWriteHold.Provider>
    : <Host />);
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

it('admits a captured VF retry only for its live item proof and original stored request', async () => {
  const resend = vi.fn(async () => saved);
  const otherResend = vi.fn(async () => saved);
  const proof = (id: string, outcome: 'answered' | 'pending' | 'lost' = 'answered') => evaluateSubject(id,
    proveRead({
      status: outcome === 'pending' ? 'loading' : 'done', data: id, retry: vi.fn(),
      protection: { key: id, refreshEpoch: 0, gateClosed: false, outcome },
    }, value => value));
  const parent = renderHook(useSubject<string>, { initialProps: proof('round') });
  const { writes, decide } = mountController('settle', { ...saved, outcome: 'unknown', retry: resend }, parent.result.current.canSend);
  await save(writes);
  decide.mockResolvedValueOnce({ ...saved, outcome: 'unknown', retry: otherResend });
  await act(async () => writes().submit('VF-003', 'confirm', 'Synthetic alternate item', { expectedVersion: 0, binding }));
  const item = renderHook(useSubject<string>, { initialProps: proof('VF-002') });
  const acquired = writes();
  const retry = (itemId: string, send = item.result.current.send) => acquired.retry(itemId, dispatch => {
    send(live => { if (live === itemId) dispatch(); });
  });
  const captured = item.result.current.send;
  item.rerender(proof('VF-002', 'pending'));
  await act(async () => retry('VF-002', captured));
  expect(resend).not.toHaveBeenCalled();
  expect(writes().unconfirmed('VF-002')).toBe(true);

  item.rerender(proof('VF-002'));
  parent.rerender(proof('round', 'pending'));
  await act(async () => retry('VF-002', captured));
  expect(resend).not.toHaveBeenCalled();
  parent.rerender(proof('round'));

  item.rerender(proof('VF-002', 'lost'));
  await act(async () => retry('VF-002', captured));
  item.rerender(proof('VF-003'));
  await act(async () => retry('VF-002', captured));
  expect(resend).not.toHaveBeenCalled();

  item.rerender(proof('VF-002'));
  await act(async () => retry('VF-003'));
  expect(otherResend).not.toHaveBeenCalled();
  await act(async () => retry('VF-002'));
  expect(resend).toHaveBeenCalledOnce();
  await act(async () => retry('VF-002'));
  expect(resend).toHaveBeenCalledOnce();
  expect(writes().unconfirmed('VF-003')).toBe(true);
});
