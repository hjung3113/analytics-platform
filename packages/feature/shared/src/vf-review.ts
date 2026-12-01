export const VF_REVISION_MAX_LENGTH = 200;
export const VF_REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/;
export const VF_DIGEST_PATTERN = /^[0-9a-f]{64}(?![\s\S])/;
export const VF_SNAPSHOT_MAX_ITEMS = 500;
export const VF_ITEM_DECISION_CHOICES = ['confirm', 'reject', 'close_unverified'] as const;
/** Longest VF human reason, in Unicode code points after trimming (the server's `vfHumanReason` and the screen check this). */
export const VF_REASON_MAX_LENGTH = 1_000;
export const VF_FOLLOWUP_KINDS = ['apply', 'remerge'] as const;
