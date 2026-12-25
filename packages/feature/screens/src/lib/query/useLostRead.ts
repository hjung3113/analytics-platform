import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';

import { ApiError } from '../api/types';
import { UnauthenticatedError } from '../api/unauthenticated';

/**
 * The server answered that this reader may not have the record: it is gone, refused, or the session is over. A timeout (408), a limiter
 * (429), a 5xx, a malformed answer and a network error may pass. Same line as `isLostRead` of `@ap/contracts`, which cannot be used here:
 * it reads the outcome of an adapter envelope, and these reads throw an `ApiError` with an HTTP status.
 */
function isRefusal(error: unknown): boolean {
  if (error instanceof UnauthenticatedError) return true;
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/**
 * Whether a failed read leaves nothing to show. TanStack Query keeps `data` when a re-read fails, so a transient failure leaves the last
 * answer on screen, with what the person is writing in it. A refusal withdraws it until the read answers again: the withdrawn answer is
 * still in the cache, and a transient failure after the refusal must not bring it back.
 */
export function useLostRead(query: Pick<UseQueryResult<unknown>, 'data' | 'dataUpdatedAt' | 'error' | 'isError'>): boolean {
  const { data, dataUpdatedAt, error, isError } = query;
  /** The answer that was refused, by its time. A newer answer, or another record, has another time. */
  const [refusedAnswer, setRefusedAnswer] = useState<number | null>(null);
  const refused = isError && isRefusal(error);
  if (refused && refusedAnswer !== dataUpdatedAt) setRefusedAnswer(dataUpdatedAt);
  return isError && (data === undefined || refused || refusedAnswer === dataUpdatedAt);
}
