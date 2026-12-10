import { useMemo } from 'react';
import { useHostSeam } from '../lib/host/host-seam';

const MISSING = '—';
type At = string | null | undefined;

/**
 * Instant text through the host's Kernel notation (kernel.md §6.3), for places that need a string rather than an element.
 * A seam without `time` has no notation available.
 */
export function useFeatureTime() {
  const { time } = useHostSeam();
  return useMemo(() => ({
    /** The host's instant-input adapter (same zone as `list`); absent without a host notation. */
    input: time?.input,
    list: (at: At, options?: { timeZone?: string }): string => at ? (time?.list(at, options) ?? MISSING) : MISSING,
    summary: (at: At): string => at ? (time?.summary(at) ?? MISSING) : MISSING,
    feed: (at: At): { text: string; title?: string } => at ? (time?.feed(at) ?? { text: MISSING }) : { text: MISSING },
  }), [time]);
}

export function FeatureTimestamp({ at, notation, className }: { at: string | null | undefined; notation: 'list' | 'summary' | 'feed'; className?: string }) {
  const format = useFeatureTime();
  if (!at) return <span className={className}>{MISSING}</span>;
  if (notation === 'feed') {
    const value = format.feed(at);
    return <time dateTime={at} title={value.title} className={className}>{value.text}</time>;
  }
  return <time dateTime={at} className={className}>{format[notation](at)}</time>;
}
