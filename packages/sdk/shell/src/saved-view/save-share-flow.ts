import type { MenuViewPanels } from '@ap/contracts';

type PendingSave = { unit: 'condition-set' | 'menu-view'; name: string; myMenu?: true };
/** The stored copy as it was last read. A condition set holds no panels. */
type CreatedView = { id: string; version: number; panels?: MenuViewPanels | null | undefined };
type SettleSave = (ok: boolean) => void;
type SaveOutcome = { kind: 'unfinished' } | { kind: 'saved' } | { kind: 'share-requested'; pending: PendingSave };

export type SaveShareAttempt = symbol;

type Idle = { kind: 'idle' };
/** Every open state carries the answer the opener waits for, so it cannot be left behind (#4755). */
type Open = { attempt: SaveShareAttempt; resolve: SettleSave } & (
  | { kind: 'saving'; outcome: SaveOutcome }
  | { kind: 'handing-off'; pending: PendingSave }
  /** `savedPanels` are those of the first save; `created` is the copy that the next share goes to, which after a conflict can hold the panels of another tab. */
  | { kind: 'sharing'; pending: PendingSave; savedPanels?: CreatedView['panels']; created?: CreatedView; error: string | null }
  | { kind: 'shared'; holdsPanels: boolean }
);

export type SaveShareState = Idle | Open;

type SaveShareEvent = { attempt: SaveShareAttempt } & (
  | { type: 'open-save'; resolve: SettleSave }
  | { type: 'saved' }
  | { type: 'prepare-share'; pending: PendingSave }
  | { type: 'close-save' }
  | { type: 'open-share' }
  | { type: 'created'; view: CreatedView }
  | { type: 'share-error'; error: string | null }
  | { type: 'shared' }
  | { type: 'close-share' }
  | { type: 'leave' }
);

type Transition = { state: SaveShareState; settle?: { resolve: SettleSave; ok: boolean } };

export function isSaveShareAttempt(state: SaveShareState, attempt: SaveShareAttempt): state is Open {
  return state.kind !== 'idle' && state.attempt === attempt;
}

/** Equal as stored JSON: the order of record keys is no difference. */
function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false;
  const peer = new Map(Object.entries(right));
  const entries = Object.entries(left);
  return entries.length === peer.size && entries.every(([key, value]) => peer.has(key) && sameJson(value, peer.get(key)));
}

/** Whether the shared copy still holds the panels that the first save stored; without panels there is nothing to lose. */
const holdsPanels = (saved: CreatedView['panels'], shared: CreatedView | undefined) => saved == null || sameJson(saved, shared?.panels);

/** The only way from an open state back to idle: the state that held the answer is gone once it is given. */
const end = ({ resolve }: Open, ok: boolean): Transition => ({ state: { kind: 'idle' }, settle: { resolve, ok } });

export function reduceSaveShare(state: SaveShareState, event: SaveShareEvent): Transition {
  const { attempt } = event;
  if (event.type === 'open-save') {
    const { resolve } = event;
    // An attempt never replaces an open one: the later opener is refused at once.
    return state.kind === 'idle'
      ? { state: { kind: 'saving', attempt, resolve, outcome: { kind: 'unfinished' } } }
      : { state, settle: { resolve, ok: false } };
  }
  if (!isSaveShareAttempt(state, attempt)) return { state };

  switch (event.type) {
    case 'saved':
      return state.kind === 'saving' && state.outcome.kind === 'unfinished'
        ? { state: { ...state, outcome: { kind: 'saved' } } }
        : { state };
    case 'prepare-share':
      return state.kind === 'saving'
        ? { state: { ...state, outcome: { kind: 'share-requested', pending: event.pending } } }
        : { state };
    case 'close-save': {
      if (state.kind !== 'saving') return { state };
      const { outcome, resolve } = state;
      return outcome.kind === 'share-requested'
        ? { state: { kind: 'handing-off', attempt, resolve, pending: outcome.pending } }
        : end(state, outcome.kind === 'saved');
    }
    case 'open-share':
      return state.kind === 'handing-off'
        ? { state: { kind: 'sharing', attempt, resolve: state.resolve, pending: state.pending, error: null } }
        : { state };
    case 'created':
      return state.kind === 'sharing' ? { state: { ...state, savedPanels: state.created ? state.savedPanels : event.view.panels, created: event.view } } : { state };
    case 'share-error':
      return state.kind === 'sharing' && state.error !== event.error
        ? { state: { ...state, error: event.error } }
        : { state };
    case 'shared':
      return state.kind === 'sharing' ? { state: { kind: 'shared', attempt, resolve: state.resolve, holdsPanels: holdsPanels(state.savedPanels, state.created) } } : { state };
    case 'close-share':
      if (state.kind === 'sharing') return end(state, false);
      // The share is done either way. A switch would drop panels that the stored copy no longer holds (#4755).
      return state.kind === 'shared' ? end(state, state.holdsPanels) : { state };
    case 'leave':
      return end(state, false);
  }
}
