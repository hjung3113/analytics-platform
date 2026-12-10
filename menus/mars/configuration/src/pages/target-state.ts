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
 * - `request`: the request the refusal answers, that of its source (see `TargetRequest`). The server can reject two different
 *   requests with equal values, and what a consumer may do with the refusal (its recovery, Retry, which page keys it
 *   rejects) belongs to that request alone (`underRequest`).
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

/**
 * Identity of what a source's query is asked beyond the Context: everything its request sends. The two sources send
 * different requests (the tree's also carries its row window), so it is given per source; one string stands for both when
 * they are asked the same. Build each from the params object the query itself is called with (`requestOf`), never from a
 * list of chosen keys: a param added to a request is then part of its identity without a change here.
 */
export type TargetRequest = string | Readonly<Record<TargetSource, string>>;

/** The identity of one request: the whole params object its query is called with. */
export function requestOf(params: object): string {
  return JSON.stringify(params);
}

function requestTo(request: TargetRequest | undefined, source: TargetSource): string | undefined {
  return typeof request === 'object' ? request[source] : request;
}

export type TargetInput = {
  contextKey: string;
  axis: TargetAxis;
  tree: MatrixAnswer;
  pivot: MatrixAnswer;
  /** The request each source is asked now. A non-pending answer in the same input answers its source's. Omit when there are no request inputs. */
  request?: TargetRequest;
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
 * link may name, and whether its request was rejected. The equipment axis's target state can come from the tree (while the
 * pivot starts, as the over-limit fallback, or because the tree's denial wins); that drives the trends, but it does not
 * say what the pivot accepts. Callers pass the axis's own query's state (`axisQueryStateOn`).
 */
function axisSource(axis: TargetAxis): TargetSource {
  return axis === 'equipment' ? 'pivot' : 'tree';
}

/** The unit list that page keys are checked against before their request is answered: only the axis's own query's list. */
export function membershipEquipment(state: TargetState, axis: TargetAxis): readonly string[] {
  return state.kind !== 'pending' && state.source === axisSource(axis) ? targetEquipment(state) : NO_EQUIPMENT;
}

/** The refusal that rejects this request's page keys: only the axis's own query's refusal of this very request. */
export function refusalOf(state: TargetState, axis: TargetAxis, request: TargetRequest): Refusal | null {
  if (state.kind !== 'refused' && state.kind !== 'too_large') return null;
  return state.source === axisSource(axis) && answersRequest(state, request) ? state.refusal : null;
}

/** Whether the refusal is its source's answer to the request that source is asked now. */
function answersRequest(state: RefusalState, request: TargetRequest | undefined): boolean {
  return state.evidence.request === requestTo(request, state.source);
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

function reduceAnswer(current: Keyed<TargetState>, { source, answer }: SelectedTargetSource, requests: TargetRequest | undefined): Keyed<TargetState> {
  if (answer == null) return current;
  const request = requestTo(requests, source);

  if (!isAnswered(answer.outcome)) return nextRefusal(current, source, answer, request);

  const equipment = readEquipment(answer);
  if (equipment === null) return nextRefusal(current, source, { ...answer, outcome: 'error', data: null, recovery: undefined }, request);

  const { contextKey, state } = current;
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

export function nextTargetState(previous: Keyed<TargetState>, { contextKey, axis, tree, pivot, request }: TargetInput): Keyed<TargetState> {
  return reduceAnswer(keptState(previous, contextKey, axis), selectTargetSource(axis, tree, pivot), request);
}

/**
 * The pivot's own state, whatever the tree answers: its unit list, or its refusal. It is pending while the pivot is off
 * and while the pivot reports the item limit, which carries neither.
 */
function nextPivotState(previous: Keyed<TargetState>, { contextKey, axis, pivot, request }: TargetInput): Keyed<TargetState> {
  const current = keptState(previous, contextKey, axis);
  if (!isSourceOn(axis, 'pivot') || isOverLimitPivot(pivot)) {
    return current.state.kind === 'pending' ? current : { contextKey, state: PENDING_TARGET };
  }
  return reduceAnswer(current, { source: 'pivot', answer: pivot }, request);
}

const capVerdicts = new WeakMap<TargetState, TargetState>();

/** The unit cap without its reply's recovery. One object per state, so a consumer sees no change between renders. */
function capVerdict(state: Extract<TargetState, { kind: 'too_large' }>): TargetState {
  let verdict = capVerdicts.get(state);
  if (!verdict) {
    const { outcome, message, correlationId } = state.refusal;
    verdict = state.refusal.recovery === undefined && state.evidence.boundResponse === null ? state : {
      ...state,
      refusal: { outcome, message, correlationId },
      evidence: { ...state.evidence, boundResponse: null },
      response: { ...state.response, recovery: undefined },
    };
    capVerdicts.set(state, verdict);
    capVerdicts.set(verdict, verdict);
  }
  return verdict;
}

/**
 * What stands of a state under `request`, the request each source is asked now. A reply's recovery (units to exclude, a
 * shorter period, Retry) and its rejection of page keys are evidence of the one request it answered
 * (docs/contract/components/19-02-shared-widget-response.md §19 «조회 응답 복구 값»), so while its source is asked another request (for the tree: also
 * another window of rows):
 * - `refused` is pending: that request is no longer asked and the current one has not answered;
 * - `too_large` keeps its verdict without the reply's recovery. The unit cap is a fact of the Context's population, like a
 *   unit list, and every request under this Context meets it again.
 * Unit lists (`ok`, `too_few`) are that population and stand under every request of the Context.
 */
function underRequest(state: TargetState, request: TargetRequest | undefined): TargetState {
  if ((state.kind !== 'refused' && state.kind !== 'too_large') || answersRequest(state, request)) return state;
  return state.kind === 'refused' ? PENDING_TARGET : capVerdict(state);
}

/**
 * The page's states, so a consumer reads the right one in the very render that changes the axis or the request, before any
 * dispatch.
 * - `tree`: the tree alone, followed on both axes because the tree is on for both. It is the item axis's target state and
 *   what the item axis's own query says about a link's page keys.
 * - `equipment`: the equipment axis's target state under the selection rule. While the axis is `item` it follows `tree`: the
 *   equipment axis starts from the tree's state, and a pivot state ends as soon as the pivot is off.
 * - `pivot`: the pivot alone, on the equipment axis. It is what the equipment axis's own query says about a link's page
 *   keys, whichever source the fail-closed `equipment` state takes.
 */
export type TargetTracks = { tree: Keyed<TargetState>; equipment: Keyed<TargetState>; pivot: Keyed<TargetState> };

export function pendingTargetTracks(contextKey: string): TargetTracks {
  const pending: Keyed<TargetState> = { contextKey, state: PENDING_TARGET };
  return { tree: pending, equipment: pending, pivot: pending };
}

/** A refusal ends when another request is asked: it does not come back when its own request is asked again later. */
function asked(track: Keyed<TargetState>, request: TargetRequest | undefined): Keyed<TargetState> {
  const state = underRequest(track.state, request);
  return state === track.state ? track : { contextKey: track.contextKey, state };
}

export function nextTargetTracks(tracks: TargetTracks, input: TargetInput): TargetTracks {
  const tree = nextTargetState(asked(tracks.tree, input.request), { ...input, axis: 'item' });
  const equipment = input.axis === 'equipment' ? nextTargetState(asked(tracks.equipment, input.request), input) : tree;
  const pivot = nextPivotState(asked(tracks.pivot, input.request), input);
  return tree === tracks.tree && equipment === tracks.equipment && pivot === tracks.pivot ? tracks : { tree, equipment, pivot };
}

/** A track under this Context identity and this request. Another Context reads as pending: consumers render before a dispatch. */
function readTrack(track: Keyed<TargetState>, contextKey: string, request: TargetRequest | undefined): TargetState {
  return track.contextKey === contextKey ? underRequest(track.state, request) : PENDING_TARGET;
}

/** The axis's target state: the unit set the trends and the matrix use, failing closed on a denial. */
export function targetStateOn(tracks: TargetTracks, contextKey: string, axis: TargetAxis, request?: TargetRequest): TargetState {
  return readTrack(axis === 'equipment' ? tracks.equipment : tracks.tree, contextKey, request);
}

/** The state of the axis's own query (item: tree, equipment: pivot): the evidence for a link's page keys. */
export function axisQueryStateOn(tracks: TargetTracks, contextKey: string, axis: TargetAxis, request?: TargetRequest): TargetState {
  return readTrack(axis === 'equipment' ? tracks.pivot : tracks.tree, contextKey, request);
}
