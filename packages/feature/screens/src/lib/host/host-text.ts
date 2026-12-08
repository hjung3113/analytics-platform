import { useHostLang } from './host-seam';

/** A user-visible string in both host languages; mirrors `Text` of `@ap/contracts`, which feature runtime source may not import (boundary rule 11 in `ops/platform-api/scripts/check-boundaries.mjs`). */
export type HostText = { ko: string; en: string };

/** A `{ ko, en }` declaration read in the host language (`MenuQueryHost lang`). */
export function useHostText() {
  const lang = useHostLang();
  return { lang, tx: (text: HostText) => text[lang] };
}

/** The English singular for a count of 1, else the plural. */
export function countedNoun(count: number, singular: string) {
  return count === 1 ? singular : `${singular}s`;
}
