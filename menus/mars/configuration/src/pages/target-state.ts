import { isAnswered, type ApiResponse } from '@ap/contracts';
import { MIN_EQUIPMENT } from '../endpoints';

type Refusal = Pick<ApiResponse<unknown>, 'outcome' | 'message' | 'correlationId' | 'recovery'>;
export type TargetState =
  | { kind: 'pending' }
  | { kind: 'ok'; equipment: readonly string[]; identity: string }
  | { kind: 'too_few'; equipment: readonly string[] }
  | { kind: 'too_large'; refusal: Refusal }
  | { kind: 'refused'; refusal: Refusal };

export const PENDING_TARGET: TargetState = { kind: 'pending' };
const NO_EQUIPMENT: readonly string[] = [];

type MatrixAnswer = ApiResponse<{ equipment: readonly string[] } | { over: true }> | null | undefined;
export type Keyed<T> = { contextKey: string; state: T };
export type TargetInput = { contextKey: string; answer: MatrixAnswer };

export function selectTargetAnswer(axis: 'item' | 'equipment', tree: MatrixAnswer, pivot: MatrixAnswer): MatrixAnswer {
  // An over-limit pivot counted items and carries no units. A pending pivot retains the prior verdict in the reducer.
  return axis === 'item' || (pivot?.outcome === 'ok' && pivot.data && 'over' in pivot.data && pivot.data.over) ? tree : pivot;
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

export function nextTargetState(previous: Keyed<TargetState>, { contextKey, answer }: TargetInput): Keyed<TargetState> {
  const current = previous.contextKey === contextKey ? previous : { contextKey, state: PENDING_TARGET };
  if (answer == null) return current;

  const { state } = current;
  const { outcome, message, correlationId, recovery } = answer;
  if (!isAnswered(outcome)) {
    const kind = outcome === 'too_large' ? 'too_large' : 'refused';
    const refusal = { outcome, message, correlationId, recovery };
    return state.kind === kind && equalRefusals(state.refusal, refusal) ? current : { contextKey, state: { kind, refusal } };
  }

  const equipment = answer.data && 'equipment' in answer.data ? answer.data.equipment : NO_EQUIPMENT;
  const kind = equipment.length >= MIN_EQUIPMENT ? 'ok' : 'too_few';
  if (state.kind === kind && state.equipment.length === equipment.length && state.equipment.every((id, index) => id === equipment[index])) {
    return current;
  }
  return { contextKey, state: kind === 'ok' ? { kind, equipment, identity: JSON.stringify([...equipment].sort()) } : { kind, equipment } };
}
