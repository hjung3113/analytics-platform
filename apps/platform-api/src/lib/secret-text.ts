import { looksSecret } from '@ap/feature-shared/core';

export { SECRET_PATTERNS, cleanText, findSecretPattern, looksSecret, oneLine } from '@ap/feature-shared/core';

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
