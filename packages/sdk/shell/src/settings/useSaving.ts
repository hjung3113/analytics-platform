import { useState } from 'react';
import type { JsonValue } from '@ap/contracts';
import { usePreferenceController, usePreferenceState } from '@ap/kernel';
import { useConfirmedPreference } from '@ap/kernel/host';
import { sameJson } from './sameJson';

/** `waiting`: the shown value is not saved. `lost`: the save failed and the value before it is back. */
export type SaveProblem = 'waiting' | 'lost' | null;

/**
 * Whether the choice made here was saved. The account tells one failure for all its keys, so an item speaks only for a value it sent itself,
 * and only for a failure that came after it. `shown` is the value on screen now.
 */
export function useSaving<T extends JsonValue>(key: string, shown: JsonValue | undefined, { reverts = false } = {}) {
  const account = usePreferenceController();
  const state = usePreferenceState(account);
  const confirmed = useConfirmedPreference(key);
  // `base`: the confirmed value the attempt started from, null while the account has not answered. `earlier`: choices made here just before that can still be confirmed first.
  const [attempt, setSent] = useState<{ value: T; version: number; reverted: number; base: { value: JsonValue | undefined } | null; earlier: readonly T[] } | null>(null);
  let sent = attempt;
  if (sent && state.status === 'ready') {
    const moved = !(sent.base && sameJson(confirmed, sent.base.value));
    // Once the value is given up nothing is on its way any more: every later change of the confirmed value was made elsewhere.
    const settled = reverts && (state.reverted ?? 0) > sent.reverted && sent.earlier.length > 0;
    if (moved || settled) {
      // Saved, or replaced by a choice made elsewhere: the attempt is over for good, so its old value can never be sent again.
      const over = moved && sent.base !== null && (sameJson(confirmed, sent.value) || !sent.earlier.some(value => sameJson(confirmed, value)));
      sent = over ? null : { ...sent, base: { value: confirmed }, earlier: settled ? [] : sent.earlier };
      setSent(sent);
    }
  }
  let problem: SaveProblem = null;
  if (sent && !sameJson(confirmed, sent.value)) {
    if (reverts && (state.reverted ?? 0) > sent.reverted) problem = sameJson(shown, sent.value) ? null : 'lost';
    // A failed save gives a reverting value up at once. Only one that could not be sent, as after a failed read, still waits.
    else if (sameJson(shown, sent.value) && state.failure !== null && state.version > sent.version && !(reverts && state.failure === 'write')) problem = 'waiting';
  }
  const note = (value: T) => {
    if (!account) return;
    const { version, reverted = 0, status } = account.state();
    setSent({ value, version, reverted, base: status === 'ready' ? { value: confirmed } : null, earlier: sent && !problem ? [...sent.earlier, sent.value] : [] });
  };
  return {
    problem,
    /** Call right after the value was handed over. */
    note,
    /** `write` hands the lost value over again; a waiting one is still with the account. */
    again: (write: (value: T) => void) => {
      if (!sent || !account) return;
      if (problem === 'lost') write(sent.value);
      else { account.retry(); note(sent.value); }
    },
  };
}
