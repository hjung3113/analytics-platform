import type { ReadState } from './contracts';

export type Admission = 'held' | 'proving' | 'lost';

/** An answered loss wins over a pending refresh. Other failures only suspend admission. */
export function readAdmission<T>(read: Pick<ReadState<T>, 'status' | 'data' | 'denied' | 'refreshing'>, matches: (data: T) => boolean): Admission {
  if (read.denied || (read.status === 'done' && (!read.data || !matches(read.data)))) return 'lost';
  return read.status === 'done' && !read.refreshing ? 'held' : 'proving';
}

/** Combines independent read or permission admissions: any confirmed loss wins; every proof must hold to admit a write. */
export function combineAdmissions(...admissions: readonly Admission[]): Admission {
  if (admissions.some(state => state === 'lost')) return 'lost';
  return admissions.every(state => state === 'held') ? 'held' : 'proving';
}

/** The single rule for whether a write or continuation step may be sent now, must wait for recheck, or must be discarded. */
export type NextStepDecision = 'send' | 'wait' | 'discard';

export function nextStepDecision(admission: Admission, active = true): NextStepDecision {
  if (!active || admission === 'lost') return 'discard';
  return admission === 'held' ? 'send' : 'wait';
}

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
  const isLost = proofs.some(proof => proof.kind === 'lost');
  const blocked = proofs.some(proof => proof.kind === 'blocked');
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
      const retries = new Set(proofs.flatMap(proof => proof.kind === 'blocked' && !proof.gateClosed && proof.retry ? [proof.retry] : []));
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
