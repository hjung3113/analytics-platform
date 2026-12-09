// The server's one secret rule for free text (#3808 rq6 Q27): log-lifecycle worker and human input, log-rules catalog
// reports and every comment route use this list. A hit refuses the input; the platform never stores or echoes the text.
// False positives are accepted on purpose (`token: expiry` is refused); the sender rewords it.

export const SECRET_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  // An API token of this platform (`ap_<8 hex>_<base64url>`, `api-tokens/token-format.ts`), found anywhere in the text.
  { name: 'api_token', pattern: /ap_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}/ },
  { name: 'private_key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'aws_access_key', pattern: /AKIA[0-9A-Z]{16}/ },
  { name: 'github_token', pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: 'slack_token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { name: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i },
  { name: 'assignment', pattern: /\b(?:password|passwd|secret|token|api[_-]?key|(?:access|auth)[_-]?token)\b["']?\s*[=:]\s*["']*[^\s"']/i },
];

/** The name of the first pattern the text matches, or null. */
export function findSecretPattern(text: string): string | null {
  for (const { name, pattern } of SECRET_PATTERNS) if (pattern.test(text)) return name;
  return null;
}

export const looksSecret = (text: string): boolean => findSecretPattern(text) !== null;

// Mirror of verification-framework `packages/host/src/ap/wire.ts` SECRET_PATTERNS (pinned 9e8cbe8), which `followup.ts`
// `decisionInput` applies to the reason of every apply-claim decision. Keep it byte-identical; VF adds vectors to
// `packages/sdk/contract-schemas/fixtures/vf-apply-reason-vectors.json` before it changes a pattern (LLC-18).
const VF_CLAIM_SECRET_PATTERNS = [
  /\bap_[a-z0-9_-]+/i,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:gh[pousr]_|github_pat_)[a-z0-9_]+/i,
  /\bxox[baprs]-[a-z0-9-]+/i,
  /\b(?:api[_-]?key|(?:access[_-]?|auth[_-]?)?token|password|(?:client[_-]?)?secret)\s*[:=]\s*\S/i,
];

export const looksVfClaimSecret = (text: string): boolean =>
  looksSecret(text) || VF_CLAIM_SECRET_PATTERNS.some((pattern) => pattern.test(text));

// eslint-disable-next-line no-control-regex -- the point: strip C0 / DEL / C1 controls
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f]/g;
/** One line: every control character removed, then trimmed. */
export const oneLine = (s: string): string => s.replace(CONTROL_ANY, '').trim();

/**
 * Text with control characters removed by `clean` (one line by default), and whether it holds a secret as sent or as
 * cleaned: removing a control character can split a pattern (`Bearer\r<token>` matches only as sent) or join one
 * (`ap_…\u0000…` only after).
 */
export function cleanText(raw: string, clean: (s: string) => string = oneLine): { text: string; secret: boolean } {
  const text = clean(raw);
  return { text, secret: looksSecret(raw) || looksSecret(text) };
}
