import { useHostLang } from './host-seam';

/** A user-visible string in both host languages; the same shape as `Text` of `@ap/contracts`, which this package does not depend on (#3761). */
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
