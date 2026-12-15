import type { ReadState } from './contracts';

export type NextStepDecision = 'send' | 'wait' | 'discard';

/** True while a read is still in flight (initial load or refresh, even over a cached empty, mismatched or refused answer). */
export function isReadPending(
  read: Pick<ReadState<unknown>, 'status' | 'refreshing'>,
): boolean {
  return read.status === 'loading' || read.refreshing === true;
}

export type ProtectedRead = {
  key: string;
  refreshEpoch: number;
  gateClosed: boolean;
  outcome: 'pending' | 'answered' | 'empty' | 'blocked' | 'lost';
};

type Proof<T> = { gateClosed: boolean } & (
  | { kind: 'held'; value: T }
  | { kind: 'proving' | 'lost' }
  | { kind: 'blocked'; retry?: () => void }
);

export function hasReadAnswer<T>(proof: Proof<T>): proof is Extract<Proof<T>, { kind: 'held' }> {
  return proof.kind === 'held';
}

export function awaitsReadAnswer(proof: Proof<unknown>): boolean {
  return proof.kind === 'proving';
}

export function isReadLost(proof: Proof<unknown>): boolean {
  return proof.kind === 'lost';
}

export function isReadBlocked(proof: Proof<unknown>): proof is Extract<Proof<unknown>, { kind: 'blocked' }> {
  return proof.kind === 'blocked';
}

export function proveRead<T, V>(
  read: ReadState<T>,
  select: (data: T | null, empty: boolean) => V | null,
): Proof<V> {
  const proof = read.protection;
  if (!proof || typeof proof.key !== 'string' || typeof proof.gateClosed !== 'boolean') {
    return { kind: 'lost', gateClosed: true };
  }
  const { gateClosed, outcome } = proof;
  if (gateClosed || outcome === 'pending') return { kind: 'proving', gateClosed };
  if (outcome === 'blocked') return { kind: 'blocked', gateClosed, retry: read.retry };
  if (outcome !== 'answered' && outcome !== 'empty') return { kind: 'lost', gateClosed };
  const value = select(read.data, outcome === 'empty');
  return value === null ? { kind: 'lost', gateClosed } : { kind: 'held', value, gateClosed };
}

export function requireRight(allowed: boolean): Proof<true> {
  return allowed ? { kind: 'held', value: true, gateClosed: false } : { kind: 'lost', gateClosed: false };
}

const issuedSubjects = new WeakSet<object>();
declare const subjectBrand: unique symbol;
export type SubjectHandle<T> = {
  readonly [subjectBrand]: true;
  readonly key: string;
  readonly value: T | null;
  readonly isHeld: boolean;
  readonly keepsHeldOutput: boolean;
  readonly isLost: boolean;
  readonly gateClosed: boolean;
  readonly retry: () => void;
};

export function evaluateSubject<T>(key: string, primary: Proof<T>, ...required: readonly Proof<unknown>[]): SubjectHandle<T> {
  const proofs = [primary, ...required];
  const gateClosed = proofs.some(proof => proof.gateClosed);
  const isLost = proofs.some(isReadLost);
  const blocked = proofs.some(isReadBlocked);
  const isHeld = !gateClosed && primary.kind === 'held' && required.every(proof => proof.kind === 'held');
  const subject = Object.freeze({
    key,
    isHeld,
    value: isHeld && primary.kind === 'held' ? primary.value : null,
    isLost,
    gateClosed,
    keepsHeldOutput: !gateClosed && !isLost && !blocked && !isHeld,
    retry: () => {
      if (isLost) return;
      const retries = new Set(proofs.flatMap(proof => isReadBlocked(proof) && !proof.gateClosed && proof.retry ? [proof.retry] : []));
      for (const retry of retries) retry();
    },
  }) as SubjectHandle<T>;
  issuedSubjects.add(subject);
  return subject;
}

export function assertSubject(subject: unknown): asserts subject is SubjectHandle<unknown> {
  if (typeof subject !== 'object' || subject === null || !issuedSubjects.has(subject)) {
    throw new Error('Protected lifecycle entry requires a valid subject');
  }
}
