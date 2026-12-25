type PendingSave = { unit: 'condition-set' | 'menu-view'; name: string; myMenu?: true };
type CreatedView = { id: string; version: number };
type SettleSave = (ok: boolean) => void;
type SaveOutcome = { kind: 'unfinished' } | { kind: 'saved' } | { kind: 'share-requested'; pending: PendingSave };

export type SaveShareAttempt = symbol;

type Idle = { kind: 'idle' };
/** Every open state carries the answer the opener waits for, so it cannot be left behind (#4755). */
type Open = { attempt: SaveShareAttempt; resolve: SettleSave } & (
  | { kind: 'saving'; outcome: SaveOutcome }
  | { kind: 'handing-off'; pending: PendingSave }
  | { kind: 'sharing'; pending: PendingSave; created?: CreatedView; error: string | null }
  | { kind: 'shared' }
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
      return state.kind === 'sharing' ? { state: { ...state, created: event.view } } : { state };
    case 'share-error':
      return state.kind === 'sharing' && state.error !== event.error
        ? { state: { ...state, error: event.error } }
        : { state };
    case 'shared':
      return state.kind === 'sharing' ? { state: { kind: 'shared', attempt, resolve: state.resolve } } : { state };
    case 'close-share':
      return state.kind === 'sharing' || state.kind === 'shared' ? end(state, state.kind === 'shared') : { state };
    case 'leave':
      return end(state, false);
  }
}
