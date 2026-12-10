import { isRateLimited, retryAfterSeconds } from '../api/types';

const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;
const MAX_QUERY_RETRY_DELAY_MS = 30_000;

export function shouldRetryRateLimit(failureCount: number, error: unknown): boolean {
  return isRateLimited(error) && failureCount === 0;
}

export function queryRetryDelay(attemptIndex: number, error: unknown): number {
  if (isRateLimited(error)) {
    return (retryAfterSeconds(error) ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS) * 1000;
  }
  return Math.min(1000 * 2 ** attemptIndex, MAX_QUERY_RETRY_DELAY_MS);
}
