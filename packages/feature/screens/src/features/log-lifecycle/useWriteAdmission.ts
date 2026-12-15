import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReadState, WriteResult } from './contracts';
import { assertSubject, type NextStepDecision, type SubjectHandle } from './readAdmission';
import { RoundWriteHold } from './roundHold';

type Proof = Pick<ReadState<unknown>, 'completedAt' | 'data' | 'retry' | 'refreshing' | 'status'>;
type Refusal = { result: WriteResult; answer: { completedAt: number | null | undefined; data: unknown }; sawUnsettled: boolean; proven: boolean };

export function useWriteAdmission(subject: SubjectHandle<unknown>, proof: Proof) {
  assertSubject(subject);
  const roundWrites = useContext(RoundWriteHold);
  const { key: identity, isLost: lost, isHeld } = subject;
  const [stored, setStored] = useState({ identity, lost, generation: 0, refusal: null as Refusal | null });
  let current = stored;
  if (stored.identity !== identity) {
    current = { identity, lost, generation: stored.generation + 1, refusal: null };
  } else if (stored.lost !== lost) {
    current = { ...stored, lost, generation: stored.generation + Number(lost) };
  }
  // A cached held answer cannot re-admit the owner after a write refused it.
  const refusal = current.refusal;
  if (refusal && !refusal.proven) {
    if ((proof.refreshing || proof.status !== 'done') && !refusal.sawUnsettled) {
      current = { ...current, refusal: { ...refusal, sawUnsettled: true } };
    } else if (isHeld && (refusal.sawUnsettled ||
      proof.completedAt !== refusal.answer.completedAt || proof.data !== refusal.answer.data)) {
      current = { ...current, refusal: { ...refusal, proven: true } };
    }
  }
  if (current !== stored) setStored(current);

  const { generation } = current;
  const awaitingProof = !!current.refusal && !current.refusal.proven;
  const active = !lost && !awaitingProof;
  const decision: NextStepDecision = active ? isHeld && !roundWrites.locked ? 'send' : 'wait' : 'discard';
  const live = useRef({ generation, active, isHeld, proof });
  useLayoutEffect(() => {
    live.current = { generation, active, isHeld, proof };
    return () => { live.current.active = false; };
  }, [generation, active, isHeld, proof]);
  const isCurrent = () => live.current.active && live.current.generation === generation;
  const nextStep = (): NextStepDecision => isCurrent() ? live.current.isHeld && roundWrites.canDispatch() ? 'send' : 'wait' : 'discard';
  function refuse(result: WriteResult) {
    if (!isCurrent()) return;
    const { completedAt, data, retry } = live.current.proof;
    live.current.active = false;
    setStored(previous => ({ ...previous, generation: generation + 1,
      refusal: { result, answer: { completedAt, data }, sawUnsettled: false, proven: false } }));
    retry();
  }

  function acknowledge() {
    if (current.refusal?.proven) setStored(previous => previous === current ? { ...previous, refusal: null } : previous);
  }

  return { generation, active, decision, canSubmit: decision === 'send', awaitingProof,
    refusal: current.refusal?.result ?? null, isCurrent, nextStep, refuse, acknowledge };
}
