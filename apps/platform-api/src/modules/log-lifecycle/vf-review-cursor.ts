import { z } from 'zod';

import { SEALED_CURSOR_TTL_MS } from '../../lib/cursor/sealed-cursor.js';
import { vfRowId } from './domain/vf-human-input.js';
import { vfItemIdField } from './domain/vf-review-snapshot.js';

export const VF_CURSOR_MAX_LENGTH = 4096;
export const vfReviewCursorSchema = z.object({
  after: z.object({ requestId: vfRowId, itemId: vfItemIdField }).strict(),
  expires: z.number().int(),
}).strict();

export function vfReviewCursorExpiry(startedAt = Date.now()) {
  return startedAt + SEALED_CURSOR_TTL_MS;
}
