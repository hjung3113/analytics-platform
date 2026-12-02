import { isAnswered, readQueryRecovery, type ApiResponse } from '@ap/contracts';
import { MIN_EQUIPMENT } from '../endpoints';

export type TargetAxis = 'item' | 'equipment';
export type TargetSource = 'tree' | 'pivot';
export type MatrixAnswer = ApiResponse<{ equipment: readonly string[] } | { over: true }> | null | undefined;

type Refusal = Pick<ApiResponse<unknown>, 'outcome' | 'message' | 'correlationId' | 'recovery'>;

/**
 * Evidence identity of a refusal: correlationId plus the exact settled envelope reference when SDK recovery
 * performs per-response equipment verification (`affectedEquipmentIds` + `authorizedEquipmentIds` in
 * packages/sdk/kernel/src/query/recovery-evidence.ts:35-63). Period/scope recovery (`maxHours`, `deniedScope`)
 * depends solely on Context and source, which are already part of state identity.
 */
export type TargetEvidence = {
  correlationId: string;
  boundResponse: ApiResponse<unknown> | null;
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
};
export type SelectedTargetSource = {
  source: TargetSource;
  answer: MatrixAnswer;
};

function isOverLimitPivot(answer: MatrixAnswer): boolean {
  return answer?.outcome === 'ok' && Boolean(answer.data && 'over' in answer.data && answer.data.over);
}

/**
 * Single source-selection rule at the reducer's input (lead decision B: fail closed at the access boundary).
 * Enabled ("on") queries: tree is enabled on both axes; pivot is enabled only on the equipment axis.
 * - item axis: tree only (pivot is disabled and never read, whatever it holds);
 * - equipment axis: if any enabled query currently answers `forbidden`, that answer is the source and wins
 *   (pivot checked first as the axis primary, then tree); otherwise pivot, or tree when pivot is `ok` with `over: true`.
 */
export function selectTargetSource(axis: TargetAxis, tree: MatrixAnswer, pivot: MatrixAnswer): SelectedTargetSource {
  if (axis === 'item') return { source: 'tree', answer: tree };
  if (pivot?.outcome === 'forbidden') return { source: 'pivot', answer: pivot };
  if (tree?.outcome === 'forbidden') return { source: 'tree', answer: tree };
  if (isOverLimitPivot(pivot)) return { source: 'tree', answer: tree };
  return { source: 'pivot', answer: pivot };
}

export function targetEquipment(state: TargetState): readonly string[] {
  return state.kind === 'ok' || state.kind === 'too_few' ? state.equipment : NO_EQUIPMENT;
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

function evidenceOf(answer: ApiResponse<unknown>): TargetEvidence {
  return {
    correlationId: answer.correlationId,
    boundResponse: hasEquipmentVerification(answer.recovery) ? answer : null,
  };
}

function equalEvidence(a: TargetEvidence, b: TargetEvidence): boolean {
  return a.correlationId === b.correlationId && a.boundResponse === b.boundResponse;
}

function equalRefusals(a: Refusal, b: Refusal): boolean {
  return a.outcome === b.outcome && a.message === b.message && a.correlationId === b.correlationId
    && stableRecovery(a.recovery) === stableRecovery(b.recovery);
}

function nextRefusal(current: Keyed<TargetState>, source: TargetSource, answer: ApiResponse<unknown>): Keyed<TargetState> {
  const { outcome, message, correlationId, recovery } = answer;
  const kind = outcome === 'too_large' ? 'too_large' : 'refused';
  const refusal: Refusal = { outcome, message, correlationId, recovery };
  const evidence = evidenceOf(answer);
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

export function nextTargetState(previous: Keyed<TargetState>, { contextKey, axis, tree, pivot }: TargetInput): Keyed<TargetState> {
  const current = previous.contextKey === contextKey ? previous : { contextKey, state: PENDING_TARGET };
  const { source, answer } = selectTargetSource(axis, tree, pivot);
  if (answer == null) return current;

  if (!isAnswered(answer.outcome)) return nextRefusal(current, source, answer);

  const equipment = readEquipment(answer);
  if (equipment === null) return nextRefusal(current, source, { ...answer, outcome: 'error', data: null, recovery: undefined });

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
