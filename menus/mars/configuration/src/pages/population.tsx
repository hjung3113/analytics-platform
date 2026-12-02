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
type MatrixAnswer = ApiResponse<{ equipment?: readonly string[] } | null> | null | undefined;
export type BlockedPopulation = Extract<Population, { kind: 'too_few' | 'too_large' }>;

/**
 * Reads the population from the matrix answer. `narrowed`: the request has a search or a value filter, so an answer that
 * carries no equipment list can be a real zero-result search.
 */
export function populationOf(answer: MatrixAnswer, narrowed: boolean): Population {
  switch (answer?.outcome) {
    case 'ok': return { kind: 'ok' };
    case 'too_large': return { kind: 'too_large', response: answer };
    case 'empty': {
      const ids = answer.data?.equipment;
      if (Array.isArray(ids)) return ids.length < MIN_EQUIPMENT ? { kind: 'too_few' } : { kind: 'ok' };
      // The shared mock server answers an explicit empty set key without a payload (06 §19). With nothing narrowing the
      // result, that is a population below two; the server cannot check page keys on that path.
      return narrowed ? { kind: 'ok' } : { kind: 'too_few' };
    }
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
