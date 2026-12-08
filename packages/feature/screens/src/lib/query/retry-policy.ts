import { isRateLimited, retryAfterSeconds } from '../api/types';

const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;
const MAX_QUERY_RETRY_DELAY_MS = 30_000;

export function shouldRetryRateLimit(failureCount: number, error: unknown): boolean {
  return isRateLimited(error) && failureCount === 0;
}

export function rateLimitRetryDelay(error: unknown): number | undefined {
  if (!isRateLimited(error)) return undefined;
  return (retryAfterSeconds(error) ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS) * 1000;
}

export function queryRetryDelay(attemptIndex: number, error: unknown): number {
  return rateLimitRetryDelay(error) ?? Math.min(1000 * 2 ** attemptIndex, MAX_QUERY_RETRY_DELAY_MS);
}
