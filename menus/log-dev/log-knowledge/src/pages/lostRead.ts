import { isAnswered, type ApiResponse } from '@ap/contracts';

/**
 * What the read answered is no longer this person's to see here: access was refused, the answer is over the limit, or the server says asking
 * again will not help (#3930). Values copied out of an earlier answer of the same read are dropped then, and stay dropped until it answers
 * again. An error without a `recovery` value may still pass, so it is not one of these.
 */
export const isLostRead = (response: ApiResponse<unknown> | null): boolean => response !== null
  && (response.outcome === 'forbidden' || response.outcome === 'too_large' || (response.outcome === 'error' && response.recovery?.retryable === false));

/**
 * The answer a re-check of several reads shows when one of them is not usable: a lost one before one that may pass. `null` = every
 * read answered.
 */
export function failedRead(responses: readonly ApiResponse<unknown>[]): ApiResponse<unknown> | null {
  const failed = responses.filter(response => !isAnswered(response.outcome));
  return failed.find(isLostRead) ?? failed[0] ?? null;
}
