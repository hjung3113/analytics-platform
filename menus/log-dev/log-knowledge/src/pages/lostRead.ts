import { isAnswered, isLostRead, type ApiResponse } from '@ap/contracts';

/**
 * The answer a re-check of several reads shows when one of them is not usable: a lost one before one that may pass. `null` = every
 * read answered.
 */
export function failedRead(responses: readonly ApiResponse<unknown>[]): ApiResponse<unknown> | null {
  const failed = responses.filter(response => !isAnswered(response.outcome));
  return failed.find(isLostRead) ?? failed[0] ?? null;
}
