type PendingSave = { unit: 'condition-set' | 'menu-view'; name: string; myMenu?: true };
type CreatedView = { id: string; version: number };
type SettleSave = (ok: boolean) => void;
type SaveOutcome = { kind: 'unfinished' } | { kind: 'saved' } | { kind: 'share-requested'; pending: PendingSave };

export type SaveShareState =
  | { kind: 'idle' }
  | { kind: 'saving'; resolve: SettleSave; outcome: SaveOutcome }
  | { kind: 'handing-off'; pending: PendingSave }
  | { kind: 'sharing'; pending: PendingSave; created?: CreatedView; error: string | null }
  | { kind: 'shared' };

type SaveShareEvent =
  | { type: 'open-save'; resolve: SettleSave }
  | { type: 'saved' }
  | { type: 'prepare-share'; pending: PendingSave }
  | { type: 'close-save' }
  | { type: 'open-share' }
  | { type: 'created'; view: CreatedView }
  | { type: 'share-error'; error: string | null }
  | { type: 'shared' }
  | { type: 'close-share' };

type Transition = { state: SaveShareState; settle?: { resolve: SettleSave; ok: boolean } };

export function reduceSaveShare(state: SaveShareState, event: SaveShareEvent): Transition {
  switch (event.type) {
    case 'open-save':
      return { state: { kind: 'saving', resolve: event.resolve, outcome: { kind: 'unfinished' } } };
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
      const next: SaveShareState = outcome.kind === 'share-requested'
        ? { kind: 'handing-off', pending: outcome.pending }
        : { kind: 'idle' };
      return { state: next, settle: { resolve, ok: outcome.kind === 'saved' } };
    }
    case 'open-share':
      return state.kind === 'handing-off'
        ? { state: { kind: 'sharing', pending: state.pending, error: null } }
        : { state };
    case 'created':
      return state.kind === 'sharing' ? { state: { ...state, created: event.view } } : { state };
    case 'share-error':
      return state.kind === 'sharing' && state.error !== event.error
        ? { state: { ...state, error: event.error } }
        : { state };
    case 'shared':
      return state.kind === 'sharing' ? { state: { kind: 'shared' } } : { state };
    case 'close-share':
      return state.kind === 'sharing' || state.kind === 'shared' ? { state: { kind: 'idle' } } : { state };
  }
}
