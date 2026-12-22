import { z } from 'zod';

// The closed list of recovery queue categories the core recovery recorder writes.
export const RECOVERY_CATEGORIES = [
  'unassigned-voc',
  'high-severity-unlinked',
  'actionable-finding-no-execution',
  'released-task-unresolved-voc',
  'bad-outcome-no-followup',
  'permission-requests-pending',
] as const;
export const recoveryCategorySchema = z.enum(RECOVERY_CATEGORIES);
export type RecoveryCategory = z.infer<typeof recoveryCategorySchema>;
