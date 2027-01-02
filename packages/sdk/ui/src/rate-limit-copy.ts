export const RATE_LIMIT_TITLE = '요청이 너무 많습니다';

export function rateLimitedMessage(wait?: string, lang: 'ko' | 'en' = 'ko'): string {
  if (lang === 'en') {
    return `Too many requests. ${wait ? `Try again in ${wait}.` : 'Try again shortly.'}`;
  }
  return `${RATE_LIMIT_TITLE}. ${wait ? `${wait} 후 다시 시도해 주세요.` : '잠시 후 다시 시도해 주세요.'}`;
}

export function formatRetryAfterSeconds(seconds: unknown, lang: 'ko' | 'en' = 'ko'): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (seconds < 60) {
    return lang === 'ko' ? `${seconds}초` : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  }
  const minutes = Math.ceil(seconds / 60);
  return lang === 'ko' ? `${minutes}분` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}
