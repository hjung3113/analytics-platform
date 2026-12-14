// rate-limit.ts — single source for the 429 rate-limit copy: the actor variant
// (#884; the router /me fallback, lib/api/errorMapper, the VOC triage policy)
// and the same-IP variant (#908; errorMapper), plus `formatRetryAfter`, the
// wait phrase both policies render from `detail.retry_after_seconds`.
// Rendered strings must stay byte-identical.

import { isRateLimited, retryAfterSeconds } from '../api/types';

export const RATE_LIMIT_TITLE = '요청이 너무 많습니다';
type RateLimitLang = 'ko' | 'en';

/**
 * Full rate-limit message: names the wait when the server sent a
 * Retry-After value, the generic form otherwise.
 */
export function rateLimitedMessage(wait?: string, lang: RateLimitLang = 'ko'): string {
  if (lang === 'en') {
    const tail = wait ? `Try again in ${wait}.` : 'Try again shortly.';
    return `Too many requests. ${tail}`;
  }
  const tail = wait ? `${wait} 후 다시 시도해 주세요.` : '잠시 후 다시 시도해 주세요.';
  return `${RATE_LIMIT_TITLE}. ${tail}`;
}

export function readErrorMessage(error: unknown, fallback: string, lang: RateLimitLang = 'ko'): string {
  if (!isRateLimited(error)) return fallback;
  return rateLimitedMessage(formatRetryAfter({ retry_after_seconds: retryAfterSeconds(error) }, lang), lang);
}

/**
 * Same-IP rate-limit message (issue #908): identical wait handling with the
 * IP prefix, shared by lib/api/errorMapper's rate_limited.ip entry.
 */
export function ipRateLimitedMessage(wait?: string, lang: RateLimitLang = 'ko'): string {
  if (lang === 'en') {
    const tail = wait ? `Try again in ${wait}.` : 'Try again shortly.';
    return `Too many requests from this IP. ${tail}`;
  }
  const tail = wait ? `${wait} 후 다시 시도해 주세요.` : '잠시 후 다시 시도해 주세요.';
  return `동일 IP에서의 요청이 너무 많습니다. ${tail}`;
}

/**
 * Wait phrase from a 429 envelope's `retry_after_seconds`.
 * A finite value above 0 and below 60 is `{n}초`; 60 or more rounds up to minutes.
 * Missing, non-finite, or non-positive values return undefined.
 */
export function formatRetryAfter(detail?: Record<string, unknown>, lang: RateLimitLang = 'ko'): string | undefined {
  const raw = detail?.retry_after_seconds;
  const secs = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  if (secs === undefined || secs <= 0) return undefined;
  if (lang === 'en') {
    if (secs < 60) return `${secs} ${secs === 1 ? 'second' : 'seconds'}`;
    const mins = Math.ceil(secs / 60);
    return `${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
  }
  if (secs < 60) return `${secs}초`;
  return `${Math.ceil(secs / 60)}분`;
}

export function previewRateLimitedMessage(
  scope: 'actor' | 'workspace',
  detail?: Record<string, unknown>,
  lang: RateLimitLang = 'ko',
): string {
  if (lang === 'en') {
    if (detail?.budget_period === 'day') {
      return scope === 'actor'
        ? 'You have reached today’s similar VOC lookup limit.'
        : 'The workspace has reached today’s similar VOC lookup limit.';
    }
    const wait = formatRetryAfter(detail, 'en');
    if (scope === 'actor') return rateLimitedMessage(wait, 'en');
    return `Too many similar VOC lookup requests across the workspace. ${wait ? `Try again in ${wait}.` : 'Try again shortly.'}`;
  }
  if (detail?.budget_period === 'day') {
    return scope === 'actor'
      ? '오늘 유사 VOC 조회 한도를 사용했습니다'
      : '플랫폼 전체의 유사 VOC 조회 한도를 사용했습니다';
  }
  const wait = formatRetryAfter(detail);
  if (scope === 'actor') return rateLimitedMessage(wait);
  return `플랫폼 전체의 유사 VOC 조회 요청이 너무 많습니다. ${wait ? `${wait} 후` : '잠시 후'} 다시 시도해 주세요.`;
}
