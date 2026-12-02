import { isAnswered, readQueryRecovery, type ApiResponse } from '@ap/contracts';
import { MIN_EQUIPMENT } from '../endpoints';

export type TargetAxis = 'item' | 'equipment';
export type TargetSource = 'tree' | 'pivot';
export type MatrixAnswer = ApiResponse<{ equipment: readonly string[] } | { over: true }> | null | undefined;

export type Refusal = Pick<ApiResponse<unknown>, 'outcome' | 'message' | 'correlationId' | 'recovery'>;

/**
 * Evidence identity of a refusal: which reply it is, beyond its values.
 * - `correlationId`.
 * - `boundResponse`: the exact settled envelope when SDK recovery performs per-response equipment verification
 *   (`affectedEquipmentIds` + `authorizedEquipmentIds` in packages/sdk/kernel/src/query/recovery-evidence.ts:35-63).
 *   Period/scope recovery (`maxHours`, `deniedScope`) depends solely on Context and source, which are already part of
 *   state identity.
 * - `request`: the request the refusal answers (see `TargetInput.request`). The server can reject two different requests
 *   with equal values, and what a consumer does with the refusal (which page keys it rejects) depends on the request.
 */
export type TargetEvidence = {
  correlationId: string;
  boundResponse: ApiResponse<unknown> | null;
  request?: string;
};

type RefusalState =
  | { kind: 'too_large'; source: TargetSource; refusal: Refusal; evidence: TargetEvidence; response: ApiResponse<unknown> }
  | { kind: 'refused'; source: TargetSource; refusal: Refusal; evidence: TargetEvidence; response: ApiResponse<unknown> };

export type TargetState =
  | { kind: 'pending' }
  | { kind: 'ok'; source: TargetSource; equipment: readonly string[]; identity: string }
  | { kind: 'too_few'; source: TargetSource; equipment: readonly string[] }
  | RefusalState;

export const PENDING_TARGET: TargetState = { kind: 'pending' };
const NO_EQUIPMENT: readonly string[] = [];

export type Keyed<T> = { contextKey: string; state: T };
export type TargetInput = {
  contextKey: string;
  axis: TargetAxis;
  tree: MatrixAnswer;
  pivot: MatrixAnswer;
  /**
   * Identity of the request inputs outside the Context that a refusal can be about (Configuration: the `ref` and
   * `filter` page keys). A non-pending answer in the same input was asked with it. Omit when there are none.
   */
  request?: string;
};
export type SelectedTargetSource = {
  source: TargetSource;
  answer: MatrixAnswer;
};

function isOverLimitPivot(answer: MatrixAnswer): boolean {
  return answer?.outcome === 'ok' && Boolean(answer.data && 'over' in answer.data && answer.data.over);
}

/**
 * The one definition of "on" (enabled): the tree on both axes, the pivot only on the equipment axis. The page enables
 * its pivot query with it, source selection reads only sources that are on, and a kept state whose source is off is dropped.
 */
export function isSourceOn(axis: TargetAxis, source: TargetSource): boolean {
  return source === 'tree' || axis === 'equipment';
}

/**
 * Single source-selection rule at the reducer's input (lead decision B: fail closed at the access boundary).
 * - item axis: tree only (pivot is off and never read, whatever it holds);
 * - equipment axis: if any query that is on currently answers `forbidden`, that answer is the source and wins
 *   (pivot checked first as the axis primary, then tree); otherwise pivot, or tree when pivot is `ok` with `over: true`.
 */
export function selectTargetSource(axis: TargetAxis, tree: MatrixAnswer, pivot: MatrixAnswer): SelectedTargetSource {
  if (!isSourceOn(axis, 'pivot')) return { source: 'tree', answer: tree };
  if (pivot?.outcome === 'forbidden') return { source: 'pivot', answer: pivot };
  if (tree?.outcome === 'forbidden') return { source: 'tree', answer: tree };
  if (isOverLimitPivot(pivot)) return { source: 'tree', answer: tree };
  return { source: 'pivot', answer: pivot };
}

export function targetEquipment(state: TargetState): readonly string[] {
  return state.kind === 'ok' || state.kind === 'too_few' ? state.equipment : NO_EQUIPMENT;
}

/**
 * The query whose matrix the axis shows. It alone is evidence for the page keys of a link on that axis: which units the
 * link may name, and whether its request was rejected. The tree's state kept on the equipment axis (while the pivot
 * starts, or as the over-limit fallback) drives the trends, but it does not say what the pivot accepts.
 */
function axisSource(axis: TargetAxis): TargetSource {
  return axis === 'equipment' ? 'pivot' : 'tree';
}

/** The unit list that page keys are checked against before their request is answered: only the axis's own query's list. */
export function membershipEquipment(state: TargetState, axis: TargetAxis): readonly string[] {
  return state.kind !== 'pending' && state.source === axisSource(axis) ? targetEquipment(state) : NO_EQUIPMENT;
}

/** The refusal that rejects this request's page keys: only the axis's own query's refusal of this very request. */
export function refusalOf(state: TargetState, axis: TargetAxis, request: string): Refusal | null {
  if (state.kind !== 'refused' && state.kind !== 'too_large') return null;
  return state.source === axisSource(axis) && state.evidence.request === request ? state.refusal : null;
}

function stableRecovery(recovery: Refusal['recovery']) {
  return JSON.stringify(recovery, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
    }
    return value;
  });
}

function hasEquipmentVerification(recovery: ApiResponse<unknown>['recovery']): boolean {
  const parsed = readQueryRecovery(recovery);
  return Boolean(parsed?.affectedEquipmentIds && parsed.authorizedEquipmentIds);
}

function evidenceOf(answer: ApiResponse<unknown>, request: string | undefined): TargetEvidence {
  return {
    correlationId: answer.correlationId,
    boundResponse: hasEquipmentVerification(answer.recovery) ? answer : null,
    ...(request === undefined ? {} : { request }),
  };
}

function equalEvidence(a: TargetEvidence, b: TargetEvidence): boolean {
  return a.correlationId === b.correlationId && a.boundResponse === b.boundResponse && a.request === b.request;
}

function equalRefusals(a: Refusal, b: Refusal): boolean {
  return a.outcome === b.outcome && a.message === b.message && a.correlationId === b.correlationId
    && stableRecovery(a.recovery) === stableRecovery(b.recovery);
}

function nextRefusal(current: Keyed<TargetState>, source: TargetSource, answer: ApiResponse<unknown>, request: string | undefined): Keyed<TargetState> {
  const { outcome, message, correlationId, recovery } = answer;
  const kind = outcome === 'too_large' ? 'too_large' : 'refused';
  const refusal: Refusal = { outcome, message, correlationId, recovery };
  const evidence = evidenceOf(answer, request);
  if (
    current.state.kind === kind
    && current.state.source === source
    && equalRefusals(current.state.refusal, refusal)
    && equalEvidence(current.state.evidence, evidence)
  ) {
    return current;
  }
  return { contextKey: current.contextKey, state: { kind, source, refusal, evidence, response: answer } };
}

function readEquipment(answer: ApiResponse<unknown>): readonly string[] | null {
  if (answer.data == null) return answer.outcome === 'empty' ? NO_EQUIPMENT : null;
  if (typeof answer.data !== 'object' || !('equipment' in answer.data)) return null;
  return Array.isArray(answer.data.equipment) ? (answer.data.equipment as readonly string[]) : null;
}

/** A kept state stands only under its own Context identity and while its source is on. */
function keptState(previous: Keyed<TargetState>, contextKey: string, axis: TargetAxis): Keyed<TargetState> {
  const { state } = previous;
  const kept = previous.contextKey === contextKey && (state.kind === 'pending' || isSourceOn(axis, state.source));
  return kept ? previous : { contextKey, state: PENDING_TARGET };
}

export function nextTargetState(previous: Keyed<TargetState>, { contextKey, axis, tree, pivot, request }: TargetInput): Keyed<TargetState> {
  const current = keptState(previous, contextKey, axis);
  const { source, answer } = selectTargetSource(axis, tree, pivot);
  if (answer == null) return current;

  if (!isAnswered(answer.outcome)) return nextRefusal(current, source, answer, request);

  const equipment = readEquipment(answer);
  if (equipment === null) return nextRefusal(current, source, { ...answer, outcome: 'error', data: null, recovery: undefined }, request);

  const { state } = current;
  const kind = equipment.length >= MIN_EQUIPMENT ? 'ok' : 'too_few';
  if (
    state.kind === kind
    && state.source === source
    && state.equipment.length === equipment.length
    && state.equipment.every((id, index) => id === equipment[index])
  ) {
    return current;
  }
  return {
    contextKey,
    state: kind === 'ok'
      ? { kind, source, equipment, identity: JSON.stringify([...equipment].sort()) }
      : { kind, source, equipment },
  };
}

/**
 * The page's state per axis, so a consumer reads the right one in the very render that changes the axis, before any
 * dispatch. `tree` is the item axis's state: the tree alone, followed on both axes because the tree is on for both.
 * `equipment` is the equipment axis's state under the selection rule. While the axis is `item` it follows `tree`: the
 * equipment axis starts from the tree's state, and a pivot state ends as soon as the pivot is off.
 */
export type TargetTracks = { tree: Keyed<TargetState>; equipment: Keyed<TargetState> };

export function pendingTargetTracks(contextKey: string): TargetTracks {
  const pending: Keyed<TargetState> = { contextKey, state: PENDING_TARGET };
  return { tree: pending, equipment: pending };
}

export function nextTargetTracks(tracks: TargetTracks, input: TargetInput): TargetTracks {
  const tree = nextTargetState(tracks.tree, { ...input, axis: 'item' });
  const equipment = input.axis === 'equipment' ? nextTargetState(tracks.equipment, input) : tree;
  return tree === tracks.tree && equipment === tracks.equipment ? tracks : { tree, equipment };
}

/** The axis's state under this Context identity. Another Context reads as pending: consumers render before a dispatch. */
export function targetStateOn(tracks: TargetTracks, contextKey: string, axis: TargetAxis): TargetState {
  const track = axis === 'equipment' ? tracks.equipment : tracks.tree;
  return track.contextKey === contextKey ? track.state : PENDING_TARGET;
}
