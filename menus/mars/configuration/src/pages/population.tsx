/** The matrix's verdict on the Context-resolved population; the lent HW Time slots and the history panel follow it. */
import { Users } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import type { ApiResponse } from '@ap/contracts';
import { OUTCOME_OPEN_CONDITIONS, OutcomeView, StateMessage, useFocusContextEditor } from '@ap/components';
import { Button } from '@ap/ui';
import { MIN_EQUIPMENT } from '../endpoints';
import type { Message } from './comparison';

export type Population =
  | { kind: 'unknown' }
  | { kind: 'ok' }
  | { kind: 'too_few' }
  | { kind: 'too_large'; response: ApiResponse<unknown> };
type MatrixAnswer = ApiResponse<{ equipment?: readonly string[] } | { over: true } | null> | null | undefined;
export type BlockedPopulation = Extract<Population, { kind: 'too_few' | 'too_large' }>;

/**
 * Reads the population from what the matrix answer proves: `ok` (with at least `MIN_EQUIPMENT` units when an `equipment` list
 * is present) or `empty` carrying at least `MIN_EQUIPMENT` resolved IDs accepts the population; `empty` without such a list
 * (0–1 resolved units, or a payload-free explicit-empty shortcut) is `too_few`, regardless of search or value filters.
 */
export function populationOf(answer: MatrixAnswer): Population {
  const ids = answer?.data && 'equipment' in answer.data ? answer.data.equipment : undefined;
  switch (answer?.outcome) {
    case 'ok':
      return Array.isArray(ids) && ids.length < MIN_EQUIPMENT ? { kind: 'too_few' } : { kind: 'ok' };
    case 'too_large': return { kind: 'too_large', response: answer };
    case 'empty':
      return Array.isArray(ids) && ids.length >= MIN_EQUIPMENT ? { kind: 'ok' } : { kind: 'too_few' };
    default: return { kind: 'unknown' };
  }
}

export const populationBlocked = (population: Population): population is BlockedPopulation =>
  population.kind === 'too_few' || population.kind === 'too_large';

/** The precondition (fewer than two units) or the refusal (over the limit) that every panel shows instead of its query. `retry` re-asks the matrix; a panel without a query of its own omits it. */
export function PopulationState({ population, m, retry }: { population: BlockedPopulation; m: Message; retry?: () => void }) {
  const { tx } = useI18n();
  const openConditions = useFocusContextEditor();
  if (population.kind === 'too_large') return <OutcomeView response={population.response} onRetry={() => retry?.()}>{() => null}</OutcomeView>;
  return <StateMessage icon={<Users className="size-4" aria-hidden />} title={m('chooseEquipment')}
    action={<Button variant="secondary" size="sm" onClick={openConditions}>{tx(OUTCOME_OPEN_CONDITIONS)}</Button>} />;
}
