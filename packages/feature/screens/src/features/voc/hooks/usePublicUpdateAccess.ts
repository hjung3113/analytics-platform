import type { MeResponse } from '../../../lib/api/me';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { type OutcomeRead, type ReadOutcome, useReadOutcome } from '../../../lib/query/useReadOutcome';
import { canUsePublicComposer } from './useComposerVisibility';

/** `unknown`: no answer, or the last read failed. It neither arms a write nor ends a draft. */
export type WriteAccess = 'allowed' | 'lost' | 'unknown';

/**
 * What a permission read says. A refusal of the question itself is a loss. An answer whose re-read failed is still in the
 * cache, but no longer allows or excludes.
 */
export function readAccess<T>(outcome: ReadOutcome, read: OutcomeRead & { data: T | undefined }, allows: (answer: T) => boolean): WriteAccess {
  if (outcome === 'refused') return 'lost';
  if (read.data === undefined || read.isError) return 'unknown';
  return allows(read.data) ? 'allowed' : 'lost';
}

/**
 * Whether this actor may publish an answer on a VOC of `managedSystemId`, the VOC's own System and never the one in the address. The close
 * rule, the Publish button and its handler read this one answer.
 * `scopeAccess`: an answer about every System that the screen already holds (`useTriageGate`). With it the point check is not asked.
 */
export function usePublicUpdateAccess({ managedSystemId, me, confirmedMe = me, scopeAccess }: {
  managedSystemId: string | undefined;
  me: MeResponse | null | undefined;
  confirmedMe?: MeResponse | null | undefined;
  scopeAccess?: WriteAccess | undefined;
}): WriteAccess {
  const check = usePermissionCheckBridge(
    { capability: 'voc.triage', ...(managedSystemId !== undefined ? { managedSystemId } : {}) },
    { enabled: managedSystemId !== undefined && scopeAccess === undefined },
  );
  const checked = readAccess(useReadOutcome(check, managedSystemId ?? ''), check, (answer) => answer.state === 'approved');
  if (me !== undefined && !canUsePublicComposer(me)) return 'lost';
  const access = scopeAccess ?? (managedSystemId === undefined ? 'unknown' : checked);
  return access === 'allowed' && !canUsePublicComposer(confirmedMe) ? 'unknown' : access;
}
