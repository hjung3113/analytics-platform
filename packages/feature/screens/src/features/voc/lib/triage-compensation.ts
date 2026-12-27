// triage-compensation.ts — compensation order for the triage undo path
// (issue #481). Not a React hook: takes the QueryClient explicitly and does
// NOT import the legacy API client — all HTTP goes through
// lib/triage-transport.ts. The step order here is FIXED (design §2):
// fresh If-Match resolution → tagged refetch failure → compensating PATCH →
// restore ONLY after the PATCH resolves.
//
// REV-1 #4: use the FRESH updated_at from the first PATCH response as the
// If-Match for the compensating PATCH. The original snapshot.ifMatch
// (voc.updated_at at confirm time) is stale once the first PATCH commits
// — reusing it self-fails with conflict.stale_write.
//
// REV-3 Cluster Y: the API client resolves `undefined` for an empty 200
// body. A guard of `output !== null` then dereferenced `output.updated_at`,
// which threw for `undefined`. When fresh `updated_at` is absent from the
// PATCH response, refetch ['voc', vocId] and pull the fresh `updated_at` off
// the refreshed envelope instead of falling back to the stale snapshot
// baseline.

import { type QueryClient, isCancelledError } from '@tanstack/react-query';
import { type VocDetailResult, vocDetailQueryOptions } from '../../../lib/cross-system/useVocDetail';
import { vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { executeCompensatingPatch } from './triage-transport';
import { type TriageOutput, type TriageSnapshot, isTriageFullOutput } from './triage-types';

export async function runTriageCompensation(args: {
  queryClient: QueryClient;
  snapshot: TriageSnapshot;
  // useUndoableMutation types the output as TOutput | null, but an empty 200
  // body arrives as undefined at runtime — accept both (REV-3 Cluster Y).
  output: TriageOutput | null | undefined;
  isCommandUserActive?: () => boolean;
  beforePatch?: () => void;
  restore: (vocId: string) => void;
}): Promise<TriageOutput | undefined> {
  const { queryClient, snapshot, output, isCommandUserActive, beforePatch, restore } = args;

  // A summary forward response (writer lost voc.read, #1187) has no updated_at:
  // it takes the refetch path, whose summary detail has none either, so the
  // compensating PATCH keeps the snapshot If-Match and surfaces the existing
  // conflict toast.
  let freshUpdatedAt: string | undefined =
    output != null && isTriageFullOutput(output) ? output.updated_at : undefined;

  if (freshUpdatedAt === undefined) {
    try {
      // Use refetchQueries with type:'all' so we refetch even when there's
      // no active observer (the detail panel may not be mounted while the
      // triage queue panel runs the undo). If the query has never been
      // populated, fall back to fetchQuery.
      await queryClient.refetchQueries({
        queryKey: vocDetailQueryKey(snapshot.vocId),
        type: 'all',
      });
      let fresh = queryClient.getQueryData<VocDetailResult>(vocDetailQueryKey(snapshot.vocId));
      while (!fresh) {
        if (isCommandUserActive?.() === false) return;
        const options = vocDetailQueryOptions(queryClient, snapshot.vocId);
        const read = queryClient.fetchQuery(options);
        const filter = { queryKey: options.queryKey, exact: true };
        const query = queryClient.getQueryCache().find(filter);
        try {
          fresh = await read;
        } catch (err) {
          // A generation change clears the old query. Ask again if the command's user is still active.
          if (!isCancelledError(err) || queryClient.getQueryCache().find(filter) === query) {
            throw err;
          }
        }
      }
      if (isCommandUserActive?.() === false) return;
      if ('updated_at' in fresh && typeof fresh.updated_at === 'string') {
        freshUpdatedAt = fresh.updated_at;
      }
    } catch (refetchErr) {
      // REV-4 P1: Refetch itself failed (network, etc.). Do NOT fall through
      // to executeCompensatingPatch with a stale If-Match — that's a
      // guaranteed 409 and provides no value to the user. Tag the error so
      // the command can show the refetch-specific notice.
      const tagged = Object.assign(
        refetchErr instanceof Error ? refetchErr : new Error(String(refetchErr)),
        { __refetchFailure: true as const },
      );
      throw tagged;
    }
  }

  // Fresh If-Match replaces ONLY snapshot.ifMatch on a shallow copy — the
  // prior severity/owner/AA values and wasConfirm are untouched, and the
  // original snapshot is never mutated in place (issue #481 risk 6).
  // A refetch that succeeded without a string updated_at intentionally falls
  // through to the stale snapshot.ifMatch — that 409 is pre-existing behavior,
  // not promoted to a refetch failure.
  const freshSnapshot: TriageSnapshot =
    freshUpdatedAt !== undefined ? { ...snapshot, ifMatch: freshUpdatedAt } : snapshot;
  beforePatch?.();
  const compensated = await executeCompensatingPatch(freshSnapshot);
  // Re-insert into queue AFTER the compensating PATCH resolves — if the PATCH
  // throws, restore must not run (server still triaged/postponed).
  restore(snapshot.vocId);
  return compensated;
}
