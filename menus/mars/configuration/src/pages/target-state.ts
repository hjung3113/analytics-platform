import { isAnswered, type ApiResponse } from '@ap/contracts';
import { MIN_EQUIPMENT } from '../endpoints';

type Refusal = Pick<ApiResponse<unknown>, 'outcome' | 'message' | 'correlationId' | 'recovery'>;
type RefusalState =
  | { kind: 'too_large'; refusal: Refusal; readonly response?: ApiResponse<unknown> }
  | { kind: 'refused'; refusal: Refusal; readonly response?: ApiResponse<unknown> };

export type TargetState =
  | { kind: 'pending' }
  | { kind: 'ok'; equipment: readonly string[]; identity: string }
  | { kind: 'too_few'; equipment: readonly string[] }
  | RefusalState;

export const PENDING_TARGET: TargetState = { kind: 'pending' };
const NO_EQUIPMENT: readonly string[] = [];

type MatrixAnswer = ApiResponse<{ equipment: readonly string[] } | { over: true }> | null | undefined;
export type TargetSource = 'tree' | 'pivot';
export type Keyed<T> = { contextKey: string; state: T };
export type TargetInput = { contextKey: string; answer: MatrixAnswer };

export function selectTargetSource(axis: 'item' | 'equipment', tree: MatrixAnswer, pivot: MatrixAnswer): TargetSource {
  // Access refusal is an access boundary: either source reporting forbidden wins, even while the other is pending or ok.
  if (axis === 'item') return tree?.outcome === 'forbidden' ? 'tree' : pivot?.outcome === 'forbidden' ? 'pivot' : 'tree';
  if (pivot?.outcome === 'forbidden') return 'pivot';
  if (tree?.outcome === 'forbidden') return 'tree';
  // An over-limit pivot counted items and carries no units. A pending pivot retains the prior verdict in the reducer.
  return pivot?.outcome === 'ok' && pivot.data && 'over' in pivot.data && pivot.data.over ? 'tree' : 'pivot';
}

export function selectTargetAnswer(axis: 'item' | 'equipment', tree: MatrixAnswer, pivot: MatrixAnswer): MatrixAnswer {
  return selectTargetSource(axis, tree, pivot) === 'tree' ? tree : pivot;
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

function equalRefusals(a: Refusal, b: Refusal) {
  return a.outcome === b.outcome && a.message === b.message && a.correlationId === b.correlationId
    && stableRecovery(a.recovery) === stableRecovery(b.recovery);
}

function refusalState(kind: 'too_large' | 'refused', refusal: Refusal, response: ApiResponse<unknown>): RefusalState {
  const state: RefusalState = { kind, refusal };
  // Keep the original settled envelope reference for Kernel recovery evidence without changing structural refusal equality.
  Object.defineProperty(state, 'response', { value: response });
  return state;
}

function nextRefusal(current: Keyed<TargetState>, answer: ApiResponse<unknown>): Keyed<TargetState> {
  const { outcome, message, correlationId, recovery } = answer;
  const kind = outcome === 'too_large' ? 'too_large' : 'refused';
  const refusal: Refusal = { outcome, message, correlationId, recovery };
  return current.state.kind === kind && equalRefusals(current.state.refusal, refusal)
    ? current
    : { contextKey: current.contextKey, state: refusalState(kind, refusal, answer) };
}

function readEquipment(answer: ApiResponse<unknown>): readonly string[] | null {
  if (answer.data == null) return answer.outcome === 'empty' ? NO_EQUIPMENT : null;
  if (typeof answer.data !== 'object' || !('equipment' in answer.data)) return null;
  return Array.isArray(answer.data.equipment) ? (answer.data.equipment as readonly string[]) : null;
}

export function nextTargetState(previous: Keyed<TargetState>, { contextKey, answer }: TargetInput): Keyed<TargetState> {
  const current = previous.contextKey === contextKey ? previous : { contextKey, state: PENDING_TARGET };
  if (answer == null) return current;

  if (!isAnswered(answer.outcome)) return nextRefusal(current, answer);

  const equipment = readEquipment(answer);
  if (equipment === null) return nextRefusal(current, { ...answer, outcome: 'error', data: null });

  const { state } = current;
  const kind = equipment.length >= MIN_EQUIPMENT ? 'ok' : 'too_few';
  if (state.kind === kind && state.equipment.length === equipment.length && state.equipment.every((id, index) => id === equipment[index])) {
    return current;
  }
  return { contextKey, state: kind === 'ok' ? { kind, equipment, identity: JSON.stringify([...equipment].sort()) } : { kind, equipment } };
}
