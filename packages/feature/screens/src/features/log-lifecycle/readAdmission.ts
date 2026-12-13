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

/** True while the read has no settled answer yet (initial load or access recheck), never for an answered loss or settled error. */
export function isReadPending(
  read: Pick<ReadState<unknown>, 'status' | 'refreshing'>,
  admission: Admission,
): boolean {
  return admission === 'proving' && (read.status === 'loading' || read.refreshing === true);
}
