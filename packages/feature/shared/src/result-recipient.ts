import { cleanText, hasTextControls } from './core/secret-text.js';
import { unsafeText } from './core/text-safety.js';

const RESULT_RECIPIENT_MAX = 200;

type ResultRecipient = { text: string } | { code: 'required' | 'malformed' | 'secret_detected' | 'too_long' };

export function parseResultRecipient(raw: unknown): ResultRecipient {
  if (typeof raw !== 'string') return { code: 'required' };
  // Reject every control character that the shared one-line cleaner would remove.
  if (unsafeText(raw) || hasTextControls(raw)) return { code: 'malformed' };
  const { text, secret } = cleanText(raw);
  if (secret) return { code: 'secret_detected' };
  if (!text) return { code: 'required' };
  if ([...text].length > RESULT_RECIPIENT_MAX) return { code: 'too_long' };
  return { text };
}
