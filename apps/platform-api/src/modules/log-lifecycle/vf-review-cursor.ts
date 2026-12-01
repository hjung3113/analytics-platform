import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { vfRowId } from './domain/vf-human-input.js';
import { vfItemIdField } from './domain/vf-review-snapshot.js';

export const VF_CURSOR_MAX_LENGTH = 4096;
const VF_CURSOR_TTL_MS = 30 * 60 * 1000;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BODY_OFFSET = NONCE_BYTES + TAG_BYTES;
export const vfReviewCursorSchema = z.object({
  after: z.object({ requestId: vfRowId, itemId: vfItemIdField }).strict(),
  expires: z.number().int(),
}).strict();

type CursorKey = z.infer<typeof vfReviewCursorSchema>;

export function vfReviewCursorExpiry(startedAt = Date.now()) {
  return startedAt + VF_CURSOR_TTL_MS;
}

/** Instance-scoped, opaque cursors. Authenticated binding carries the caller, list and its read scope. */
export function createVfReviewCursorCodec<Cursor extends CursorKey>(schema: z.ZodType<Cursor>) {
  const key = randomBytes(32);
  return {
    encode(binding: readonly unknown[], cursor: Cursor): string {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(binding)));
      const body = Buffer.concat([cipher.update(JSON.stringify(cursor)), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
    },
    decode(binding: readonly unknown[], value: string): Cursor | null {
      try {
        const bytes = Buffer.from(value, 'base64url');
        if (bytes.length <= BODY_OFFSET || bytes.toString('base64url') !== value) return null;
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, NONCE_BYTES));
        cipher.setAAD(Buffer.from(JSON.stringify(binding)));
        cipher.setAuthTag(bytes.subarray(NONCE_BYTES, BODY_OFFSET));
        const body = Buffer.concat([cipher.update(bytes.subarray(BODY_OFFSET)), cipher.final()]);
        const cursor = schema.safeParse(JSON.parse(body.toString()));
        return cursor.success && cursor.data.expires > Date.now() ? cursor.data : null;
      } catch {
        // Malformed or unauthenticated bytes have the same invalid-cursor response.
        return null;
      }
    },
  };
}
