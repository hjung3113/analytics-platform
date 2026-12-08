import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { z } from 'zod';

/** How long a page cursor stays valid after its list was first read. */
export const SEALED_CURSOR_TTL_MS = 30 * 60 * 1000;

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BODY_OFFSET = NONCE_BYTES + TAG_BYTES;

/** What a cursor is bound to: the caller, the query and its read scope, as bytes or as a JSON-serializable tuple. */
export type CursorBinding = Buffer | readonly unknown[];
const aad = (binding: CursorBinding): Buffer => (Buffer.isBuffer(binding) ? binding : Buffer.from(JSON.stringify(binding)));

/**
 * Instance-scoped opaque page cursors: AES-256-GCM over the JSON payload with a per-process key, authenticated
 * against `binding`, so a cursor never survives a restart, reaches another instance or serves another query (the
 * client restarts at the first page). `decode` also checks the payload against `schema` and its `expires`: a malformed,
 * forged, foreign, mis-shaped or expired token decodes to null, and every caller answers that the same way.
 */
export function createSealedCursor<T extends { expires: number }>(schema: z.ZodType<T>) {
  const key = randomBytes(32);
  return {
    encode(binding: CursorBinding, value: T): string {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(binding));
      const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
    },
    decode(binding: CursorBinding, token: string): T | null {
      try {
        const bytes = Buffer.from(token, 'base64url');
        if (bytes.length <= BODY_OFFSET || bytes.toString('base64url') !== token) return null;
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, NONCE_BYTES));
        cipher.setAAD(aad(binding));
        cipher.setAuthTag(bytes.subarray(NONCE_BYTES, BODY_OFFSET));
        const body = Buffer.concat([cipher.update(bytes.subarray(BODY_OFFSET)), cipher.final()]);
        const value = schema.safeParse(JSON.parse(body.toString('utf8')));
        return value.success && value.data.expires > Date.now() ? value.data : null;
      } catch {
        return null;
      }
    },
  };
}
