import { useMemo, useRef, useState } from 'react';
import type { Text } from '@ap/contracts';
import {
  changedChartKeys, chartActionById, chartKeymap, chooseChartKeySet, hasChartKeyChoices, readChartKeys, refusal, resetChartKeys, takeChartKey, turnOffChartKey,
  type ChartActionId, type ChartKeys, type ChartKeySet,
} from '@ap/components/host';
import { usePreferenceState, type PreferenceController } from '@ap/kernel';
import { sameJson } from './sameJson';
import { T } from './text';
import { useSaving } from './useSaving';

/**
 * The one thing under way in the whole list: a press being waited for, or the question before a key is taken from another action.
 * `turn` tells a step from a later one of the same row. A question keeps what was asked for, `null` being
 * the default of the set, and not who loses it, which the saved keys decide.
 */
export type ChartKeyStep =
  | { id: ChartActionId; turn: number; at: 'press'; refused: { binding: string; reason: Text } | null }
  | { id: ChartActionId; turn: number; at: 'question'; binding: string | null; byMenu: boolean };
export type ChartKeysState = ReturnType<typeof useChartKeys>;

/** The chart keys of the account as the window shows and changes them, and where the focus goes after each change. */
export function useChartKeys(account: PreferenceController) {
  const { status, failure } = usePreferenceState(account);
  const stored = account.get('chartKeys');
  const keys = useMemo(() => readChartKeys(stored), [stored]);
  const keymap = useMemo(() => chartKeymap(keys), [keys]);
  const changed = useMemo(() => changedChartKeys(keys), [keys]);
  // Until the account has answered, a choice would write over keys nobody has seen.
  const unread: 'chartKeysLoading' | 'chartKeysUnread' | null = stored !== undefined ? null : status === 'loading' ? 'chartKeysLoading' : failure === 'read' ? 'chartKeysUnread' : null;
  const saving = useSaving<ChartKeys>('chartKeys', stored ?? keys, T.chartKeys, { reverts: true });
  const [step, setStep] = useState<ChartKeyStep | null>(null);
  const turns = useRef(0);
  const changeButtons = useRef(new Map<ChartActionId, HTMLButtonElement>());
  const setBox = useRef<HTMLDivElement>(null);

  /** The keys at this moment: another tab can have changed them since the last render. */
  const present = () => readChartKeys(account.get('chartKeys'));
  const write = (next: ChartKeys) => {
    if (sameJson(next, present())) return;
    // An older server refuses every write that holds this key, which must not keep the other settings waiting (ADR-0098).
    account.set('chartKeys', next, { revertOnFailure: true });
    saving.note(next);
  };
  /** To what is there in every state of the list: the button that changes a row, or the set for what belongs to no row. */
  const focusHome = (id: ChartActionId | null) => {
    (id === null ? setBox.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') : changeButtons.current.get(id))?.focus();
  };
  const finish = (id: ChartActionId) => { setStep(null); focusHome(id); };
  const take = (id: ChartActionId, binding: string | null) => { write(takeChartKey(present(), id, binding).keys); finish(id); };
  const request = (id: ChartActionId, binding: string | null, byMenu: boolean) => {
    if (takeChartKey(present(), id, binding).off.length > 0) setStep({ id, turn: ++turns.current, at: 'question', binding, byMenu });
    else take(id, binding);
  };

  return {
    keys, keymap, changed, unread, step, changeButtons, setBox, focusHome,
    canResetAll: hasChartKeyChoices(keys),
    problem: saving.problem && T[saving.problem === 'lost' ? 'chartKeysLost' : 'chartKeysWaiting'],
    saveAgain: () => saving.again(write),
    readAgain: () => account.retry(),
    waitForPress: (id: ChartActionId) => { setStep({ id, turn: ++turns.current, at: 'press', refused: null }); focusHome(id); },
    /** Ends whatever is under way without moving the focus, or only the given step when it still is. */
    end: (which?: ChartKeyStep) => setStep(now => !which || now?.turn === which.turn ? null : now),
    /** Returns whether there was something to cancel. */
    cancel: () => {
      if (!step) return false;
      finish(step.id);
      return true;
    },
    /** A press or a choice from the menu. Returns whether it was taken: saved, or asked about. */
    offer: (id: ChartActionId, binding: string, byMenu = false): boolean => {
      const reason = refusal(binding, chartActionById(id).takes);
      if (reason) { setStep(now => now?.at === 'press' ? { ...now, refused: { binding, reason } } : now); return false; }
      request(id, binding, byMenu);
      return true;
    },
    accept: () => { if (step?.at === 'question') take(step.id, step.binding); },
    turnOff: (id: ChartActionId) => { write(turnOffChartKey(present(), id)); finish(id); },
    reset: (id: ChartActionId) => request(id, null, false),
    /** Its button goes away with the last change. */
    resetAll: () => { setStep(null); write(resetChartKeys(present())); focusHome(null); },
    chooseSet: (set: ChartKeySet) => { setStep(null); write(chooseChartKeySet(present(), set)); },
  };
}
