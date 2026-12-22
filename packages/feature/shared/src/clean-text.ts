import { looksSecret } from './core/secret-text.js';

// eslint-disable-next-line no-control-regex -- the point: strip C0 / DEL / C1 controls
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f]/g;
/** One line: every control character removed, then trimmed. */
export const oneLine = (s: string): string => s.replace(CONTROL_ANY, '').trim();
export const hasTextControls = (s: string): boolean => s.replace(CONTROL_ANY, '') !== s;

/**
 * Text with control characters removed by `clean` (one line by default), and whether it holds a secret as sent or as
 * cleaned: removing a control character can split a pattern (`Bearer\r<token>` matches only as sent) or join one
 * (`ap_…\u0000…` only after).
 */
export function cleanText(raw: string, clean: (s: string) => string = oneLine): { text: string; secret: boolean } {
  const text = clean(raw);
  return { text, secret: looksSecret(raw) || looksSecret(text) };
}
