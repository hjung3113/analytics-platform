import { formatNumber } from '@ap/contracts';

/** The seconds of a bar's length, as every surface of the menu that writes one shows it: thousandths below a second, else one decimal. */
export const barSeconds = (ms: number, lang: 'ko' | 'en', maximumFractionDigits = Math.abs(ms) < 1_000 ? 3 : 1): string =>
  formatNumber(ms / 1_000, lang, { maximumFractionDigits });
