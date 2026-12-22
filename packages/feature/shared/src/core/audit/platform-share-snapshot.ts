import { z } from 'zod';

export const PLATFORM_SHARE_SNAPSHOT_AUDIT_EVENT_TYPES = [
  'share_snapshot_issued',
  'share_snapshot_revoked',
] as const;

const detail = z.object({
  snapshot_id: z.string().min(1),
  menu_id: z.string().min(1),
}).strict();

export const PLATFORM_SHARE_SNAPSHOT_AUDIT_EVENT_DETAIL_SCHEMAS = {
  share_snapshot_issued: detail,
  share_snapshot_revoked: detail,
} as const satisfies Record<(typeof PLATFORM_SHARE_SNAPSHOT_AUDIT_EVENT_TYPES)[number], z.ZodTypeAny>;
