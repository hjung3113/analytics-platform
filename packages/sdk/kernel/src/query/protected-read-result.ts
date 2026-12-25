import { isAnswered } from '@ap/contracts';
import type { QueryState } from './query';

/**
 * What a screen may show of one protected read (contract §17/§19). The only place that decides it: a closed gate or an
 * answer that is being read again shows nothing of the earlier answer, and a refusal is kept apart from a failure.
 * `answered` carries the data as received, so an `empty` answer may have none; the caller decides what that stands for.
 */
export function classifyProtectedRead<T>(query: Pick<QueryState<T>, 'status' | 'response'>, gateOpen: boolean) {
  const response = gateOpen && query.status !== 'refreshing' ? query.response : null;
  if (!response) return { status: 'loading' } as const;
  if (response.outcome === 'forbidden') return { status: 'denied', response } as const;
  if (!isAnswered(response.outcome)) return { status: 'error', response } as const;
  return { status: 'answered', data: response.data, response } as const;
}
